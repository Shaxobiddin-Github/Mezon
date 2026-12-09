import { createHash } from 'node:crypto';
import {
  type ClientPlatform,
  type LegalAudience,
  type LegalConsentItemDto,
  type LegalConsentStatusResponseDto,
  type LegalDocumentResponseDto,
  LegalDocumentKindSchema,
  type LegalDocumentSummaryDto,
  type LegalErrorCode,
  type MembershipKind,
  type PlatformLocale,
} from '@mezon/contracts';
import type {
  CloudLegalStore,
  LegalActor,
  LegalConsentContext,
  LegalConsentRow,
  LegalVersionRow,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { z } from 'zod';
import type { SettingsService } from '../settings/settings-service.js';
import { LEGAL_PLACEHOLDERS, type LocalizedLegalText } from './legal-placeholders.js';
import { LEGAL_SETTINGS } from './legal-settings.js';

const DAY_MS = 86_400_000n;

export type LegalAdminErrorCode =
  | 'INVALID_DOCUMENT'
  | 'NO_DRAFT'
  | 'NOT_PUBLISHED'
  | 'EFFECTIVE_IN_PAST'
  | 'EFFECTIVE_BEFORE_PREVIOUS'
  | 'NOTICE_TOO_SHORT';

/** A refusal the caller is meant to understand; anything else is a 500. */
export class LegalError extends Error {
  constructor(
    readonly code: LegalErrorCode | LegalAdminErrorCode,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'LegalError';
  }
}

const text = (max: number) => z.string().trim().min(1).max(max);
const localized = (max: number) =>
  z.strictObject({
    'uz-Latn': text(max),
    'uz-Cyrl': text(max).optional(),
    ru: text(max).optional(),
  });

/** What an author hands in for a draft. The body is Markdown. */
export const LegalDraftInputSchema = z.strictObject({
  kind: LegalDocumentKindSchema,
  title: localized(300),
  body: localized(200_000),
  changeSummary: localized(2000).optional(),
  /** False for an edit that does not change the meaning: nobody is asked to accept again. */
  requiresReconsent: z.boolean().default(true),
});
export type LegalDraftInput = z.input<typeof LegalDraftInputSchema>;

const LOCALE_ORDER: readonly PlatformLocale[] = ['uz-Latn', 'uz-Cyrl', 'ru'];

/** Stable JSON of a localized text: the same text always gives the same string (and hash). */
function canonical(value: LocalizedLegalText): string {
  const out: Record<string, string> = {};
  for (const locale of LOCALE_ORDER) {
    const line = value[locale];
    if (line !== undefined) out[locale] = line;
  }
  return JSON.stringify(out);
}

export function legalContentHash(titleJson: string, bodyJson: string): string {
  return createHash('sha256').update(`${titleJson}\n${bodyJson}`, 'utf8').digest('hex');
}

/** The text in the asked language, or in `uz-Latn` (always present) when it has none. */
function pick(json: string, locale: PlatformLocale): { text: string; locale: PlatformLocale } {
  const value = JSON.parse(json) as Partial<Record<PlatformLocale, string>>;
  const own = value[locale];
  return own !== undefined
    ? { text: own, locale }
    : { text: value['uz-Latn'] ?? '', locale: 'uz-Latn' };
}

export interface ConsentState {
  /** The version in force now: the one to show and to accept. */
  readonly current: LegalVersionRow;
  readonly accepted: boolean;
  readonly acceptedVersion: number | null;
  readonly acceptedAtMs: bigint | null;
  readonly dueAtMs: bigint;
  readonly blocking: boolean;
}

/**
 * Where one account stands on one document. Pure: no clock, no database.
 *
 * A consent stays valid until a later version that `requiresReconsent` comes into force; small
 * edits do not ask anyone again. The grace period is for people who were already there when that
 * version came into force: for them an unaccepted document starts to block when the grace
 * period is over. An account opened later has no grace: it is asked on the sign-in screen.
 */
export function resolveConsentState(params: {
  /** Published, not withdrawn versions of one kind. */
  readonly versions: readonly LegalVersionRow[];
  /** This account's consents to that kind. */
  readonly consents: readonly LegalConsentRow[];
  readonly nowMs: bigint;
  readonly graceMs: bigint;
  readonly accountCreatedAtMs: bigint;
}): ConsentState | null {
  const { versions, consents, nowMs } = params;
  const inForce = versions
    .filter((v) => v.effectiveFromMs !== null && v.effectiveFromMs <= nowMs)
    .sort((a, b) => a.version - b.version);
  const current = inForce[inForce.length - 1];
  const first = inForce[0];
  if (!current || !first) return null;
  const floor = [...inForce].reverse().find((v) => v.requiresReconsent) ?? first;

  // A consent to a withdrawn version does not count; one to a version that is published but not
  // yet in force does (the person accepted the new text early).
  const live = new Set(versions.map((v) => v.id));
  let best: LegalConsentRow | null = null;
  for (const c of consents) {
    if (live.has(c.documentVersionId) && (best === null || c.version > best.version)) best = c;
  }
  const accepted = best !== null && best.version >= floor.version;
  const floorFromMs = floor.effectiveFromMs ?? 0n;
  const dueAtMs =
    params.accountCreatedAtMs >= floorFromMs
      ? params.accountCreatedAtMs
      : floorFromMs + params.graceMs;
  return {
    current,
    accepted,
    acceptedVersion: best?.version ?? null,
    acceptedAtMs: best?.acceptedAtMs ?? null,
    dueAtMs,
    blocking: !accepted && nowMs >= dueAtMs,
  };
}

/** The part of an account the legal module needs; `IdentityAccountRow` fits. */
export interface LegalAccount {
  readonly id: UuidV7;
  readonly createdAtMs: bigint;
  readonly locale: PlatformLocale;
}

export interface ConsentEvidence {
  readonly context: LegalConsentContext;
  readonly locale: PlatformLocale;
  readonly platform: ClientPlatform | null;
  readonly sessionId: string | null;
  readonly ip: string;
  readonly userAgent: string;
}

const DISABLED_STATUS: LegalConsentStatusResponseDto = {
  enabled: false,
  consentRequired: false,
  blocking: false,
  documents: [],
};

function byKind<T extends { readonly kind: string }>(rows: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.kind);
    if (list) list.push(row);
    else map.set(row.kind, [row]);
  }
  return map;
}

function toSummary(v: LegalVersionRow, locale: PlatformLocale): LegalDocumentSummaryDto {
  const title = pick(v.titleJson, locale);
  return {
    versionId: v.id,
    kind: v.kind,
    version: v.version,
    title: title.text,
    locale: title.locale,
    effectiveFromMs: Number(v.effectiveFromMs ?? 0n),
    contentHash: v.contentHash,
  };
}

/**
 * Legal documents and the consent registry. Everything a person sees is gated by the
 * `legal.consent.enabled` setting; preparing and publishing versions works regardless, so the
 * texts can be loaded before the mechanism is switched on.
 */
export class LegalService {
  constructor(
    private readonly deps: {
      readonly store: CloudLegalStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  isEnabled(): Promise<boolean> {
    return this.deps.settings.get(LEGAL_SETTINGS.enabled);
  }

  // ---- what people see ----

  /** Kinds an audience must accept, in the order of the setting, without repeats. */
  private async requiredKinds(audiences: readonly LegalAudience[]): Promise<string[]> {
    const required = await this.deps.settings.get(LEGAL_SETTINGS.requiredDocuments);
    const kinds = new Set<string>(required.all ?? []);
    for (const audience of audiences) {
      for (const kind of required[audience] ?? []) kinds.add(kind);
    }
    return [...kinds];
  }

  /** The versions in force: for one audience, or every document when no audience is given. */
  async currentDocuments(params: {
    readonly audience?: LegalAudience;
    readonly locale: PlatformLocale;
  }): Promise<{ enabled: boolean; documents: LegalDocumentSummaryDto[] }> {
    if (!(await this.isEnabled())) return { enabled: false, documents: [] };
    const published = byKind(await this.deps.store.listPublished());
    const kinds = params.audience
      ? await this.requiredKinds([params.audience])
      : [...published.keys()];
    const nowMs = BigInt(this.deps.clock.nowMs());
    const documents: LegalDocumentSummaryDto[] = [];
    for (const kind of kinds) {
      const state = resolveConsentState({
        versions: published.get(kind) ?? [],
        consents: [],
        nowMs,
        graceMs: 0n,
        accountCreatedAtMs: 0n,
      });
      if (state) documents.push(toSummary(state.current, params.locale));
    }
    return { enabled: true, documents };
  }

  /** One document with its text: the version in force, or a given published version. */
  async getDocument(params: {
    readonly kind: string;
    readonly locale: PlatformLocale;
    readonly version?: number;
  }): Promise<LegalDocumentResponseDto> {
    const notFound = () => new LegalError('LEGAL_DOCUMENT_NOT_FOUND', 404, 'No such document');
    if (!(await this.isEnabled())) throw notFound();
    const versions = (await this.deps.store.listPublished()).filter((v) => v.kind === params.kind);
    const found =
      params.version === undefined
        ? resolveConsentState({
            versions,
            consents: [],
            nowMs: BigInt(this.deps.clock.nowMs()),
            graceMs: 0n,
            accountCreatedAtMs: 0n,
          })?.current
        : versions.find((v) => v.version === params.version);
    if (!found) throw notFound();
    const summary = toSummary(found, params.locale);
    return {
      ...summary,
      // Title and body are shown in one language: the one the title resolved to.
      body: pick(found.bodyJson, summary.locale).text,
      changeSummary:
        found.changeSummaryJson === null
          ? null
          : pick(found.changeSummaryJson, summary.locale).text,
    };
  }

  /** What this account must accept and what it already has. */
  async status(params: {
    readonly account: LegalAccount;
    readonly membershipKinds: readonly MembershipKind[];
    readonly locale?: PlatformLocale;
  }): Promise<LegalConsentStatusResponseDto> {
    if (!(await this.isEnabled())) return DISABLED_STATUS;
    const { store, settings, clock } = this.deps;
    const [kinds, graceDays, published, consents] = await Promise.all([
      this.requiredKinds(params.membershipKinds),
      settings.get(LEGAL_SETTINGS.reconsentGraceDays),
      store.listPublished(),
      store.listConsents(params.account.id),
    ]);
    const versionsByKind = byKind(published);
    const consentsByKind = byKind(consents);
    const locale = params.locale ?? params.account.locale;
    const documents: LegalConsentItemDto[] = [];
    for (const kind of kinds) {
      const state = resolveConsentState({
        versions: versionsByKind.get(kind) ?? [],
        consents: consentsByKind.get(kind) ?? [],
        nowMs: BigInt(clock.nowMs()),
        graceMs: BigInt(graceDays) * DAY_MS,
        accountCreatedAtMs: params.account.createdAtMs,
      });
      // A required document nobody has published yet cannot be accepted, so it is not asked for.
      if (!state) continue;
      documents.push({
        ...toSummary(state.current, locale),
        accepted: state.accepted,
        acceptedVersion: state.acceptedVersion,
        acceptedAtMs: state.acceptedAtMs === null ? null : Number(state.acceptedAtMs),
        dueAtMs: Number(state.dueAtMs),
        blocking: state.blocking,
      });
    }
    return {
      enabled: true,
      consentRequired: documents.some((d) => !d.accepted),
      blocking: documents.some((d) => d.blocking),
      documents,
    };
  }

  /**
   * Records that the account accepted these versions. `strict` refuses an id that is not a
   * published version; the sign-in hook passes false and simply skips such ids.
   */
  async accept(params: {
    readonly account: LegalAccount;
    readonly versionIds: readonly string[];
    readonly evidence: ConsentEvidence;
    readonly strict: boolean;
  }): Promise<number> {
    if (params.versionIds.length === 0 || !(await this.isEnabled())) return 0;
    const published = new Map((await this.deps.store.listPublished()).map((v) => [v.id, v]));
    const versions: LegalVersionRow[] = [];
    for (const id of new Set(params.versionIds)) {
      const version = published.get(id);
      if (version) versions.push(version);
      else if (params.strict) {
        throw new LegalError('LEGAL_VERSION_UNKNOWN', 400, 'Unknown document version');
      }
    }
    return this.deps.store.recordConsents(
      params.account.id,
      versions.map((v) => ({
        documentVersionId: v.id,
        kind: v.kind,
        version: v.version,
        contentHash: v.contentHash,
        ...params.evidence,
      })),
      this.deps.clock.nowMs(),
    );
  }

  /**
   * For a module that must not go on without the documents (placing an order, going on shift):
   * throws `LEGAL_CONSENT_REQUIRED` when something is unaccepted and past its grace period.
   */
  async requireCurrent(params: {
    readonly account: LegalAccount;
    readonly membershipKinds: readonly MembershipKind[];
  }): Promise<void> {
    if ((await this.status(params)).blocking) {
      throw new LegalError('LEGAL_CONSENT_REQUIRED', 403, 'Legal documents must be accepted first');
    }
  }

  // ---- preparing and publishing versions ----

  listVersions(kind?: string): Promise<LegalVersionRow[]> {
    return this.deps.store.listVersions(kind);
  }

  /** Creates or replaces the draft of the next version of a kind. */
  async saveDraft(input: LegalDraftInput, actor: LegalActor): Promise<LegalVersionRow> {
    const parsed = LegalDraftInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new LegalError(
        'INVALID_DOCUMENT',
        400,
        `Document is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
    }
    const titleJson = canonical(parsed.data.title);
    const bodyJson = canonical(parsed.data.body);
    return this.deps.store.saveDraft({
      kind: parsed.data.kind,
      titleJson,
      bodyJson,
      changeSummaryJson: parsed.data.changeSummary ? canonical(parsed.data.changeSummary) : null,
      contentHash: legalContentHash(titleJson, bodyJson),
      requiresReconsent: parsed.data.requiresReconsent,
      actor,
      nowMs: this.deps.clock.nowMs(),
    });
  }

  /**
   * Publishes the draft of a kind. From then on its text cannot change. It comes into force at
   * `effectiveFromMs` (now when omitted), never in the past, never before the version it replaces,
   * and not sooner than the notice period unless the change is marked urgent.
   */
  async publish(params: {
    readonly kind: string;
    readonly effectiveFromMs?: UnixMs;
    readonly urgent?: boolean;
    readonly actor: LegalActor;
  }): Promise<LegalVersionRow> {
    const { store, settings, clock } = this.deps;
    const nowMs = clock.nowMs();
    const now = BigInt(nowMs);
    const versions = await store.listVersions(params.kind);
    const draft = versions.find((v) => v.status === 'draft');
    if (!draft) throw new LegalError('NO_DRAFT', 404, `No draft of "${params.kind}" to publish`);
    const effective = BigInt(params.effectiveFromMs ?? nowMs);
    if (effective < now) {
      throw new LegalError(
        'EFFECTIVE_IN_PAST',
        400,
        'A version cannot come into force in the past',
      );
    }
    const noticeDays = await settings.get(LEGAL_SETTINGS.minNoticeDays);
    if (params.urgent !== true && effective < now + BigInt(noticeDays) * DAY_MS) {
      throw new LegalError(
        'NOTICE_TOO_SHORT',
        400,
        `A new version needs ${String(noticeDays)} days of notice (or mark it urgent)`,
      );
    }
    const previous = versions
      .filter((v) => v.status === 'published')
      .reduce<bigint>(
        (max, v) => ((v.effectiveFromMs ?? 0n) > max ? (v.effectiveFromMs ?? 0n) : max),
        0n,
      );
    if (effective < previous) {
      throw new LegalError(
        'EFFECTIVE_BEFORE_PREVIOUS',
        400,
        'A version cannot come into force before the version it replaces',
      );
    }
    const published = await store.publish({
      id: draft.id,
      effectiveFromMs: unixMsFromBigInt(effective),
      actor: params.actor,
      nowMs,
    });
    if (!published)
      throw new LegalError('NO_DRAFT', 404, 'The draft was published by someone else');
    return published;
  }

  /** Takes a wrongly published version out of use. Consents given to it stop counting. */
  async withdraw(id: string, actor: LegalActor): Promise<LegalVersionRow> {
    const row = await this.deps.store.withdraw({ id, actor, nowMs: this.deps.clock.nowMs() });
    if (!row) throw new LegalError('NOT_PUBLISHED', 404, 'No published version with this id');
    return row;
  }

  /**
   * Saves a placeholder draft for every document of the specification that has no version yet.
   * Nothing is published: a person decides that. Returns the kinds that got a draft.
   */
  async seedPlaceholders(actor: LegalActor): Promise<string[]> {
    const existing = new Set((await this.deps.store.listVersions()).map((v) => v.kind));
    const created: string[] = [];
    for (const doc of LEGAL_PLACEHOLDERS) {
      if (existing.has(doc.kind)) continue;
      await this.saveDraft({ kind: doc.kind, title: doc.title, body: doc.body }, actor);
      created.push(doc.kind);
    }
    return created;
  }
}
