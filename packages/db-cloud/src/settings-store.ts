import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';

/** `store` is one branch (a `cloud_stores` row); its value wins over its organization's. */
export type SettingScopeKind = 'platform' | 'region' | 'organization' | 'store';

export interface SettingScope {
  readonly kind: SettingScopeKind;
  /** Region, organization or store id; null for the platform scope. */
  readonly id: string | null;
}

export interface SettingRow {
  readonly id: string;
  readonly key: string;
  readonly scopeKind: SettingScopeKind;
  readonly scopeId: string | null;
  /** Null removes the override: the scope falls back to its parent. */
  readonly valueJson: string | null;
  readonly effectiveFromMs: bigint;
  readonly createdAtMs: bigint;
  readonly changedBy: string;
  readonly changedByName: string;
  readonly note: string | null;
  readonly approvedBy: string | null;
  readonly cancelledAtMs: bigint | null;
}

export interface SecretRow {
  readonly key: string;
  readonly scopeKind: SettingScopeKind;
  readonly scopeId: string | null;
  readonly ciphertext: string;
  readonly version: number;
  readonly updatedAtMs: bigint;
  readonly changedByName: string;
}

export interface RegionParentRow {
  readonly id: string;
  readonly parentId: string | null;
}

/** A region as the settings screen names it when a value is set for that region only. */
export interface RegionNameRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: string;
  readonly code: string;
  readonly nameJson: string;
  readonly status: string;
}

interface SettingSqlRow {
  id: string;
  key: string;
  scope_kind: SettingScopeKind;
  scope_id: string | null;
  value_json: string | null;
  effective_from_ms: string;
  created_at_ms: string;
  changed_by: string;
  changed_by_name: string;
  note: string | null;
  approved_by: string | null;
  cancelled_at_ms: string | null;
}

const SETTING_COLUMNS = `id, key, scope_kind, scope_id, value_json, effective_from_ms, created_at_ms,
  changed_by, changed_by_name, note, approved_by, cancelled_at_ms`;

function toSettingRow(r: SettingSqlRow): SettingRow {
  return {
    id: r.id,
    key: r.key,
    scopeKind: r.scope_kind,
    scopeId: r.scope_id,
    valueJson: r.value_json,
    effectiveFromMs: BigInt(r.effective_from_ms),
    createdAtMs: BigInt(r.created_at_ms),
    changedBy: r.changed_by,
    changedByName: r.changed_by_name,
    note: r.note,
    approvedBy: r.approved_by,
    cancelledAtMs: r.cancelled_at_ms === null ? null : BigInt(r.cancelled_at_ms),
  };
}

/**
 * Storage of the settings mechanism. Settings are platform data (no tenant context); who may
 * change them is decided by the caller. Past values are never rewritten: `appendSetting` only
 * adds rows, and the one thing that may change on a row is its cancellation mark.
 */
export class CloudSettingsStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  /** Every row that is not cancelled, oldest first. The table is small; the service caches it. */
  async loadLiveSettings(): Promise<SettingRow[]> {
    const res = await this.pool.query<SettingSqlRow>(
      `SELECT ${SETTING_COLUMNS} FROM platform_settings
        WHERE cancelled_at_ms IS NULL ORDER BY effective_from_ms, created_at_ms, id`,
    );
    return res.rows.map(toSettingRow);
  }

  async loadRegionParents(): Promise<RegionParentRow[]> {
    const res = await this.pool.query<{ id: string; parent_id: string | null }>(
      'SELECT id, parent_id FROM platform_regions',
    );
    return res.rows.map((r) => ({ id: r.id, parentId: r.parent_id }));
  }

  async listRegions(): Promise<RegionNameRow[]> {
    const res = await this.pool.query<{
      id: string;
      parent_id: string | null;
      kind: string;
      code: string;
      name_json: string;
      status: string;
    }>('SELECT id, parent_id, kind, code, name_json, status FROM platform_regions ORDER BY code');
    return res.rows.map((r) => ({
      id: r.id,
      parentId: r.parent_id,
      kind: r.kind,
      code: r.code,
      nameJson: r.name_json,
      status: r.status,
    }));
  }

  async appendSetting(params: {
    readonly key: string;
    readonly scope: SettingScope;
    readonly valueJson: string | null;
    readonly effectiveFromMs: UnixMs;
    readonly changedBy: string;
    readonly changedByName: string;
    readonly note: string | null;
    readonly approvedBy: string | null;
    readonly nowMs: UnixMs;
  }): Promise<SettingRow> {
    const res = await this.pool.query<SettingSqlRow>(
      `INSERT INTO platform_settings (id, created_at_ms, updated_at_ms, key, scope_kind, scope_id,
              value_json, effective_from_ms, changed_by, changed_by_name, note, approved_by)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${SETTING_COLUMNS}`,
      [
        this.nextId(),
        params.nowMs,
        params.key,
        params.scope.kind,
        params.scope.id,
        params.valueJson,
        params.effectiveFromMs,
        params.changedBy,
        params.changedByName,
        params.note,
        params.approvedBy,
      ],
    );
    return toSettingRow(res.rows[0]);
  }

  /** Cancels a change that has not taken effect yet. Returns false when there is nothing to cancel. */
  async cancelPending(params: {
    readonly id: string;
    readonly cancelledBy: string;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE platform_settings SET cancelled_at_ms = $2, cancelled_by = $3, updated_at_ms = $2
        WHERE id = $1::uuid AND cancelled_at_ms IS NULL AND effective_from_ms > $2`,
      [params.id, params.nowMs, params.cancelledBy],
    );
    return (res.rowCount ?? 0) > 0;
  }

  /** Full history of one key in one scope, newest first, cancelled rows included. */
  async history(key: string, scope: SettingScope, limit = 100): Promise<SettingRow[]> {
    const res = await this.pool.query<SettingSqlRow>(
      `SELECT ${SETTING_COLUMNS} FROM platform_settings
        WHERE key = $1 AND scope_kind = $2 AND scope_id IS NOT DISTINCT FROM $3::uuid
        ORDER BY created_at_ms DESC, id DESC LIMIT $4`,
      [key, scope.kind, scope.id, limit],
    );
    return res.rows.map(toSettingRow);
  }

  async loadSecrets(): Promise<SecretRow[]> {
    const res = await this.pool.query<{
      key: string;
      scope_kind: SettingScopeKind;
      scope_id: string | null;
      ciphertext: string;
      version: number;
      updated_at_ms: string;
      changed_by_name: string;
    }>(
      `SELECT key, scope_kind, scope_id, ciphertext, version, updated_at_ms, changed_by_name
         FROM platform_secrets`,
    );
    return res.rows.map((r) => ({
      key: r.key,
      scopeKind: r.scope_kind,
      scopeId: r.scope_id,
      ciphertext: r.ciphertext,
      version: r.version,
      updatedAtMs: BigInt(r.updated_at_ms),
      changedByName: r.changed_by_name,
    }));
  }

  /** Stores a new ciphertext (or an empty string to remove the secret) and bumps the version. */
  async putSecret(params: {
    readonly key: string;
    readonly scope: SettingScope;
    readonly ciphertext: string;
    readonly changedBy: string;
    readonly changedByName: string;
    readonly nowMs: UnixMs;
  }): Promise<number> {
    const res = await this.pool.query<{ version: number }>(
      `INSERT INTO platform_secrets (id, created_at_ms, updated_at_ms, key, scope_kind, scope_id,
              ciphertext, version, changed_by, changed_by_name)
       VALUES ($1, $2, $2, $3, $4, $5, $6, 1, $7, $8)
       ON CONFLICT (key, scope_kind, (coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)))
       DO UPDATE SET ciphertext = EXCLUDED.ciphertext, version = platform_secrets.version + 1,
                     changed_by = EXCLUDED.changed_by, changed_by_name = EXCLUDED.changed_by_name,
                     updated_at_ms = EXCLUDED.updated_at_ms
       RETURNING version`,
      [
        this.nextId(),
        params.nowMs,
        params.key,
        params.scope.kind,
        params.scope.id,
        params.ciphertext,
        params.changedBy,
        params.changedByName,
      ],
    );
    return res.rows[0].version;
  }
}
