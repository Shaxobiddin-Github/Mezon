import type {
  CloudSettingsStore,
  RegionNameRow,
  SecretRow,
  SettingRow,
  SettingScope,
  SettingScopeKind,
} from '@mezon/db-cloud';
import type { UnixMs } from '@mezon/domain';
import { z } from 'zod';
import type { SettingDefinition, SettingsRegistry } from './registry.js';
import type { SecretBox } from './secret-box.js';

const DAY_MS = 86_400_000;

export type SettingsErrorCode =
  | 'UNKNOWN_KEY'
  | 'INVALID_VALUE'
  | 'SCOPE_NOT_ALLOWED'
  | 'EFFECTIVE_IN_PAST'
  | 'NOTICE_TOO_SHORT'
  | 'NOTHING_TO_CANCEL'
  | 'SECRETS_UNAVAILABLE';

export class SettingsError extends Error {
  constructor(
    readonly code: SettingsErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'SettingsError';
  }
}

/** Where a value is asked for. Without a context the platform-wide value is returned. */
export interface SettingContext {
  readonly regionId?: string | null;
  readonly organizationId?: string | null;
  /** A branch (`cloud_stores` id). Its value wins over the organization's. */
  readonly storeId?: string | null;
  /** Value in force at this moment (for explaining an old order); default is now. */
  readonly atMs?: UnixMs;
}

export interface SettingActor {
  /** Stable reference: `platform_admin:<id>`, `cli`. */
  readonly id: string;
  readonly name: string;
}

export interface SettingView {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  readonly hint: string | null;
  readonly unit: string | null;
  readonly options: Readonly<Record<string, string>> | null;
  /** The merchant can change it in the cabinet too. */
  readonly merchantEditable: boolean;
  /** JSON Schema of the value, so a panel can draw the right control. */
  readonly schema: unknown;
  readonly scopes: readonly SettingScopeKind[];
  readonly minNoticeDays: number | null;
  readonly defaultValue: unknown;
  readonly value: unknown;
  /** Which scope the value in force comes from; `default` when nothing overrides it. */
  readonly source: SettingScopeKind | 'default';
  /** Changes of this context's scopes that have been saved but are not in force yet. */
  readonly pending: readonly {
    readonly id: string;
    readonly scope: SettingScope;
    readonly value: unknown;
    readonly effectiveFromMs: number;
    readonly changedByName: string;
  }[];
}

export interface MerchantSettingView {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  readonly hint: string | null;
  readonly options: Readonly<Record<string, string>> | null;
  readonly unit: string | null;
  /** Where the merchant may set it. */
  readonly scopes: readonly ('organization' | 'store')[];
  /** JSON Schema of the value, so the cabinet can draw the right control. */
  readonly schema: unknown;
  readonly defaultValue: unknown;
  /** Value in force for the organization, or for the branch when one was asked for. */
  readonly value: unknown;
  readonly source: SettingScopeKind | 'default';
  /** The organization's own override, null when it has none. */
  readonly organizationValue: unknown;
  /** The branch's own override, null when it has none or no branch was asked for. */
  readonly storeValue: unknown;
}

export interface SecretView {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  readonly scope: SettingScope;
  readonly isSet: boolean;
  readonly version: number;
  readonly updatedAtMs: number | null;
  readonly changedByName: string | null;
}

interface Snapshot {
  readonly loadedAtMs: number;
  readonly settings: readonly SettingRow[];
  readonly secrets: readonly SecretRow[];
  readonly regionParent: ReadonlyMap<string, string | null>;
}

/** JSON Schema of a setting's value; null when the schema cannot be expressed. */
function settingJsonSchema(definition: SettingDefinition<unknown>): unknown {
  try {
    return z.toJSONSchema(definition.schema, { unrepresentable: 'any' });
  } catch {
    return null;
  }
}

const sameScope = (row: { scopeKind: string; scopeId: string | null }, scope: SettingScope) =>
  row.scopeKind === scope.kind && row.scopeId === scope.id;

const slotOf = (key: string, scope: SettingScope) => `${key}|${scope.kind}|${scope.id ?? ''}`;

/**
 * The settings mechanism. A value is resolved from the most specific scope that overrides it:
 * organization, then the region and its parents, then the platform, then the default written
 * next to the definition. Every change carries its author and the moment it takes effect, and
 * nothing is ever rewritten.
 *
 * Reads are served from a short-lived snapshot of the (small) tables, so asking for a setting
 * on every request costs nothing; a change made on this server is visible at once, one made
 * elsewhere after `cacheTtlMs`.
 */
export class SettingsService {
  private snapshot: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;
  private generation = 0;

  constructor(
    private readonly deps: {
      readonly store: CloudSettingsStore;
      readonly registry: SettingsRegistry;
      readonly clock: { nowMs(): UnixMs };
      /** Null when the server has no secrets key: credentials cannot be stored or read. */
      readonly secretBox: SecretBox | null;
      readonly cacheTtlMs?: number;
    },
  ) {}

  get registry(): SettingsRegistry {
    return this.deps.registry;
  }

  async get<T>(definition: SettingDefinition<T>, context: SettingContext = {}): Promise<T> {
    const snapshot = await this.current();
    return this.resolve(definition, context, snapshot).value;
  }

  /** Everything that can be changed, with the value in force for the given context. */
  async describe(context: SettingContext = {}): Promise<SettingView[]> {
    const snapshot = await this.current();
    const atMs = BigInt(context.atMs ?? this.deps.clock.nowMs());
    const chain = this.scopeChain(context, snapshot);
    return this.deps.registry.listSettings().map((definition) => {
      const resolved = this.resolve(definition, context, snapshot);
      return {
        key: definition.key,
        group: definition.group,
        title: definition.title,
        hint: definition.hint ?? null,
        unit: definition.unit ?? null,
        options: definition.options ?? null,
        merchantEditable: definition.merchantEditable === true,
        schema: settingJsonSchema(definition),
        scopes: definition.scopes,
        minNoticeDays: definition.minNoticeDays ?? null,
        defaultValue: definition.defaultValue,
        value: resolved.value,
        source: resolved.source,
        pending: snapshot.settings
          .filter(
            (row) =>
              row.key === definition.key &&
              row.effectiveFromMs > atMs &&
              chain.some((scope) => sameScope(row, scope)),
          )
          .map((row) => ({
            id: row.id,
            scope: { kind: row.scopeKind, id: row.scopeId },
            value: row.valueJson === null ? null : safeJson(row.valueJson),
            effectiveFromMs: Number(row.effectiveFromMs),
            changedByName: row.changedByName,
          })),
      };
    });
  }

  /**
   * Stage 10: the overrides saved exactly at one scope that are in force now (key → value), so a
   * panel can show what that scope set itself and offer to remove it.
   */
  async ownValues(scope: SettingScope): Promise<Map<string, unknown>> {
    const snapshot = await this.current();
    const atMs = BigInt(this.deps.clock.nowMs());
    const out = new Map<string, unknown>();
    for (const row of snapshot.settings) {
      if (row.effectiveFromMs > atMs || !sameScope(row, scope)) continue;
      if (row.valueJson === null) out.delete(row.key);
      else out.set(row.key, safeJson(row.valueJson));
    }
    return out;
  }

  /**
   * Saves a change. `value: null` removes the override of that scope. Without
   * `effectiveFromMs` the change is in force immediately.
   */
  /**
   * What the merchant's cabinet shows: every merchant setting with the value in force for the
   * organization (or the branch), where it comes from, and the merchant's own overrides.
   */
  async describeForMerchant(context: {
    readonly organizationId: string;
    readonly storeId?: string | null;
    readonly regionId?: string | null;
  }): Promise<MerchantSettingView[]> {
    const snapshot = await this.current();
    const atMs = BigInt(this.deps.clock.nowMs());
    const own = (key: string, scope: SettingScope): unknown => {
      let inForce: SettingRow | undefined;
      for (const row of snapshot.settings) {
        if (row.key === key && row.effectiveFromMs <= atMs && sameScope(row, scope)) inForce = row;
      }
      return inForce?.valueJson == null ? null : safeJson(inForce.valueJson);
    };
    return this.deps.registry.listMerchantSettings().map((definition) => {
      const resolved = this.resolve(definition, context, snapshot);
      return {
        key: definition.key,
        group: definition.group,
        title: definition.title,
        hint: definition.hint ?? null,
        options: definition.options ?? null,
        unit: definition.unit ?? null,
        scopes: definition.scopes.filter(
          (k): k is 'organization' | 'store' => k === 'organization' || k === 'store',
        ),
        schema: settingJsonSchema(definition),
        defaultValue: definition.defaultValue,
        value: resolved.value,
        source: resolved.source,
        organizationValue: definition.scopes.includes('organization')
          ? own(definition.key, { kind: 'organization', id: context.organizationId })
          : null,
        storeValue:
          context.storeId && definition.scopes.includes('store')
            ? own(definition.key, { kind: 'store', id: context.storeId })
            : null,
      };
    });
  }

  async set(params: {
    readonly key: string;
    readonly scope: SettingScope;
    readonly value: unknown;
    readonly effectiveFromMs?: UnixMs;
    readonly actor: SettingActor;
    readonly note?: string | null;
    readonly approvedBy?: string | null;
    /** Skips the notice period of the key; the note must say why. */
    readonly urgent?: boolean;
  }): Promise<SettingRow> {
    const definition = this.deps.registry.setting(params.key);
    if (!definition) throw new SettingsError('UNKNOWN_KEY', `Unknown setting: ${params.key}`);
    this.assertScope(definition.scopes, params.scope, params.key);

    let valueJson: string | null = null;
    if (params.value !== null) {
      const parsed = definition.schema.safeParse(params.value);
      if (!parsed.success) {
        throw new SettingsError(
          'INVALID_VALUE',
          `Value does not fit ${params.key}`,
          parsed.error.flatten(),
        );
      }
      valueJson = JSON.stringify(parsed.data);
    }

    const nowMs = this.deps.clock.nowMs();
    const effectiveFromMs = params.effectiveFromMs ?? nowMs;
    // A minute of slack for clock differences between the panel and the server.
    if (BigInt(effectiveFromMs) < BigInt(nowMs) - 60_000n) {
      throw new SettingsError('EFFECTIVE_IN_PAST', 'A change cannot take effect in the past');
    }
    const noticeMs = BigInt((definition.minNoticeDays ?? 0) * DAY_MS);
    if (noticeMs > 0n && BigInt(effectiveFromMs) < BigInt(nowMs) + noticeMs) {
      if (params.urgent !== true || !params.note?.trim()) {
        throw new SettingsError(
          'NOTICE_TOO_SHORT',
          `${params.key} needs ${String(definition.minNoticeDays)} days of notice; an urgent change needs a note`,
          { minNoticeDays: definition.minNoticeDays },
        );
      }
    }

    const row = await this.deps.store.appendSetting({
      key: params.key,
      scope: params.scope,
      valueJson,
      effectiveFromMs: effectiveFromMs < nowMs ? nowMs : effectiveFromMs,
      changedBy: params.actor.id,
      changedByName: params.actor.name,
      note: params.note?.trim() || null,
      approvedBy: params.approvedBy ?? null,
      nowMs,
    });
    this.invalidate();
    return row;
  }

  /** Cancels a saved change before it takes effect. */
  async cancelPending(id: string, actor: SettingActor): Promise<void> {
    const cancelled = await this.deps.store.cancelPending({
      id,
      cancelledBy: actor.id,
      nowMs: this.deps.clock.nowMs(),
    });
    if (!cancelled) {
      throw new SettingsError('NOTHING_TO_CANCEL', 'No pending change with this id');
    }
    this.invalidate();
  }

  async history(key: string, scope: SettingScope): Promise<SettingRow[]> {
    if (!this.deps.registry.setting(key)) {
      throw new SettingsError('UNKNOWN_KEY', `Unknown setting: ${key}`);
    }
    return this.deps.store.history(key, scope);
  }

  /** The regions a value can be set for, with their names. Read on demand: only the panel asks. */
  async regions(): Promise<RegionNameRow[]> {
    return this.deps.store.listRegions();
  }

  /** Stores a credential encrypted. `value: null` removes it. */
  async setSecret(params: {
    readonly key: string;
    readonly scope: SettingScope;
    readonly value: string | null;
    readonly actor: SettingActor;
  }): Promise<{ version: number }> {
    const definition = this.deps.registry.secret(params.key);
    if (!definition) throw new SettingsError('UNKNOWN_KEY', `Unknown secret: ${params.key}`);
    this.assertScope(definition.scopes, params.scope, params.key);
    const box = this.deps.secretBox;
    if (!box) {
      throw new SettingsError(
        'SECRETS_UNAVAILABLE',
        'This server has no SETTINGS_SECRET_KEY, so credentials cannot be stored',
      );
    }
    if (params.value !== null && (params.value.length === 0 || params.value.length > 8192)) {
      throw new SettingsError('INVALID_VALUE', 'A secret must be 1 to 8192 characters');
    }
    const version = await this.deps.store.putSecret({
      key: params.key,
      scope: params.scope,
      ciphertext:
        params.value === null ? '' : box.seal(params.value, slotOf(params.key, params.scope)),
      changedBy: params.actor.id,
      changedByName: params.actor.name,
      nowMs: this.deps.clock.nowMs(),
    });
    this.invalidate();
    return { version };
  }

  /**
   * The credential for server-side use only (an adapter talking to its provider). Null when it
   * is not set, was removed, or cannot be decrypted with this server's key.
   */
  async getSecret(key: string, context: SettingContext = {}): Promise<string | null> {
    if (!this.deps.registry.secret(key)) {
      throw new SettingsError('UNKNOWN_KEY', `Unknown secret: ${key}`);
    }
    const box = this.deps.secretBox;
    if (!box) return null;
    const snapshot = await this.current();
    for (const scope of this.scopeChain(context, snapshot)) {
      const row = snapshot.secrets.find((s) => s.key === key && sameScope(s, scope));
      if (row && row.ciphertext !== '') return box.open(row.ciphertext, slotOf(key, scope));
    }
    return null;
  }

  /** What the panel may see about credentials: whether each one is set, never the value. */
  async describeSecrets(): Promise<SecretView[]> {
    const snapshot = await this.current();
    return this.deps.registry.listSecrets().flatMap((definition) => {
      const rows = snapshot.secrets.filter((s) => s.key === definition.key);
      const platform = rows.find((s) => s.scopeKind === 'platform');
      const views: SecretView[] = [
        {
          key: definition.key,
          group: definition.group,
          title: definition.title,
          scope: { kind: 'platform', id: null },
          isSet: platform !== undefined && platform.ciphertext !== '',
          version: platform?.version ?? 0,
          updatedAtMs: platform ? Number(platform.updatedAtMs) : null,
          changedByName: platform?.changedByName ?? null,
        },
      ];
      for (const row of rows.filter((s) => s.scopeKind !== 'platform')) {
        views.push({
          key: definition.key,
          group: definition.group,
          title: definition.title,
          scope: { kind: row.scopeKind, id: row.scopeId },
          isSet: row.ciphertext !== '',
          version: row.version,
          updatedAtMs: Number(row.updatedAtMs),
          changedByName: row.changedByName,
        });
      }
      return views;
    });
  }

  /** Drops the snapshot, so the next read sees the database. */
  invalidate(): void {
    this.generation += 1;
    this.snapshot = null;
    this.loading = null;
  }

  private assertScope(
    allowed: readonly SettingScopeKind[],
    scope: SettingScope,
    key: string,
  ): void {
    if ((scope.kind === 'platform') !== (scope.id === null)) {
      throw new SettingsError('SCOPE_NOT_ALLOWED', 'A region or organization scope needs an id');
    }
    if (scope.kind !== 'platform' && !allowed.includes(scope.kind)) {
      throw new SettingsError('SCOPE_NOT_ALLOWED', `${key} cannot be changed per ${scope.kind}`);
    }
  }

  /** Most specific first: organization, region and its parents, platform. */
  private scopeChain(context: SettingContext, snapshot: Snapshot): SettingScope[] {
    const chain: SettingScope[] = [];
    if (context.storeId) chain.push({ kind: 'store', id: context.storeId });
    if (context.organizationId) chain.push({ kind: 'organization', id: context.organizationId });
    let regionId = context.regionId ?? null;
    for (let depth = 0; regionId !== null && depth < 8; depth += 1) {
      chain.push({ kind: 'region', id: regionId });
      regionId = snapshot.regionParent.get(regionId) ?? null;
    }
    chain.push({ kind: 'platform', id: null });
    return chain;
  }

  private resolve<T>(
    definition: SettingDefinition<T>,
    context: SettingContext,
    snapshot: Snapshot,
  ): { value: T; source: SettingScopeKind | 'default' } {
    const atMs = BigInt(context.atMs ?? this.deps.clock.nowMs());
    for (const scope of this.scopeChain(context, snapshot)) {
      if (scope.kind !== 'platform' && !definition.scopes.includes(scope.kind)) continue;
      // Rows are ordered by effective time, then by when they were written: the last match wins.
      let inForce: SettingRow | undefined;
      for (const row of snapshot.settings) {
        if (row.key === definition.key && row.effectiveFromMs <= atMs && sameScope(row, scope)) {
          inForce = row;
        }
      }
      if (!inForce || inForce.valueJson === null) continue;
      const parsed = definition.schema.safeParse(safeJson(inForce.valueJson));
      // A stored value that no longer fits the schema (the code changed) is ignored, not fatal.
      if (parsed.success) return { value: parsed.data, source: scope.kind };
    }
    return { value: definition.defaultValue, source: 'default' };
  }

  private async current(): Promise<Snapshot> {
    const ttl = this.deps.cacheTtlMs ?? 15_000;
    const now = Date.now();
    if (this.snapshot && now - this.snapshot.loadedAtMs < ttl) return this.snapshot;
    if (!this.loading) {
      const started = this.load();
      this.loading = started;
      void started.finally(() => {
        if (this.loading === started) this.loading = null;
      });
    }
    return this.loading;
  }

  private async load(): Promise<Snapshot> {
    const generation = this.generation;
    const [settings, secrets, regions] = await Promise.all([
      this.deps.store.loadLiveSettings(),
      this.deps.store.loadSecrets(),
      this.deps.store.loadRegionParents(),
    ]);
    const snapshot: Snapshot = {
      loadedAtMs: Date.now(),
      settings,
      secrets,
      regionParent: new Map(regions.map((r) => [r.id, r.parentId])),
    };
    // A change saved while this read was in flight must not be hidden by it.
    if (generation === this.generation) this.snapshot = snapshot;
    return snapshot;
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}
