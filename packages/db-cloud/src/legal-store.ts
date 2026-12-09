import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgAccountContext } from './connection.js';

export type LegalVersionStatus = 'draft' | 'published' | 'withdrawn';
export type LegalConsentContext = 'sign_in' | 'prompt';

export interface LegalVersionRow {
  readonly id: string;
  readonly kind: string;
  readonly version: number;
  readonly status: LegalVersionStatus;
  readonly titleJson: string;
  readonly bodyJson: string;
  readonly changeSummaryJson: string | null;
  readonly contentHash: string;
  readonly requiresReconsent: boolean;
  readonly effectiveFromMs: bigint | null;
  readonly createdAtMs: bigint;
  readonly createdByName: string;
  readonly publishedAtMs: bigint | null;
  readonly publishedByName: string | null;
  readonly withdrawnAtMs: bigint | null;
}

export interface LegalConsentRow {
  readonly id: string;
  readonly documentVersionId: string;
  readonly kind: string;
  readonly version: number;
  readonly contentHash: string;
  readonly acceptedAtMs: bigint;
  readonly locale: string;
  readonly context: LegalConsentContext;
}

export interface LegalConsentInput {
  readonly documentVersionId: string;
  readonly kind: string;
  readonly version: number;
  readonly contentHash: string;
  readonly locale: string;
  readonly context: LegalConsentContext;
  readonly platform: string | null;
  readonly sessionId: string | null;
  readonly ip: string;
  readonly userAgent: string;
}

export interface LegalActor {
  /** Stable reference: `platform_admin:<id>`, `cli`. */
  readonly id: string;
  readonly name: string;
}

interface VersionSqlRow {
  id: string;
  kind: string;
  version: number;
  status: LegalVersionStatus;
  title_json: string;
  body_json: string;
  change_summary_json: string | null;
  content_hash: string;
  requires_reconsent: boolean;
  effective_from_ms: string | null;
  created_at_ms: string;
  created_by_name: string;
  published_at_ms: string | null;
  published_by_name: string | null;
  withdrawn_at_ms: string | null;
}

const VERSION_COLUMNS = `id, kind, version, status, title_json, body_json, change_summary_json,
  content_hash, requires_reconsent, effective_from_ms, created_at_ms, created_by_name,
  published_at_ms, published_by_name, withdrawn_at_ms`;

const big = (v: string | null): bigint | null => (v === null ? null : BigInt(v));

function toVersionRow(r: VersionSqlRow): LegalVersionRow {
  return {
    id: r.id,
    kind: r.kind,
    version: r.version,
    status: r.status,
    titleJson: r.title_json,
    bodyJson: r.body_json,
    changeSummaryJson: r.change_summary_json,
    contentHash: r.content_hash,
    requiresReconsent: r.requires_reconsent,
    effectiveFromMs: big(r.effective_from_ms),
    createdAtMs: BigInt(r.created_at_ms),
    createdByName: r.created_by_name,
    publishedAtMs: big(r.published_at_ms),
    publishedByName: r.published_by_name,
    withdrawnAtMs: big(r.withdrawn_at_ms),
  };
}

/**
 * Storage of legal document versions and of the consent registry. Document versions are
 * platform data (who may change them is decided by the caller); consents belong to one account
 * and are read and written only inside that account's context.
 */
export class CloudLegalStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  /** Every version of one kind (or of all kinds), oldest first. The table is small. */
  async listVersions(kind?: string): Promise<LegalVersionRow[]> {
    const res = await this.pool.query<VersionSqlRow>(
      `SELECT ${VERSION_COLUMNS} FROM legal_document_versions
        WHERE ($1::text IS NULL OR kind = $1) ORDER BY kind, version`,
      [kind ?? null],
    );
    return res.rows.map(toVersionRow);
  }

  /** Published versions that were not withdrawn, oldest first: what consents are checked against. */
  async listPublished(): Promise<LegalVersionRow[]> {
    const res = await this.pool.query<VersionSqlRow>(
      `SELECT ${VERSION_COLUMNS} FROM legal_document_versions
        WHERE status = 'published' ORDER BY kind, version`,
    );
    return res.rows.map(toVersionRow);
  }

  async getVersion(id: string): Promise<LegalVersionRow | null> {
    const res = await this.pool.query<VersionSqlRow>(
      `SELECT ${VERSION_COLUMNS} FROM legal_document_versions WHERE id = $1::uuid`,
      [id],
    );
    const row = res.rows[0];
    return row ? toVersionRow(row) : null;
  }

  /**
   * Creates the draft of the next version of a kind, or replaces the text of the draft that is
   * already there. Published versions are never touched.
   */
  async saveDraft(params: {
    readonly kind: string;
    readonly titleJson: string;
    readonly bodyJson: string;
    readonly changeSummaryJson: string | null;
    readonly contentHash: string;
    readonly requiresReconsent: boolean;
    readonly actor: LegalActor;
    readonly nowMs: UnixMs;
  }): Promise<LegalVersionRow> {
    const updated = await this.pool.query<VersionSqlRow>(
      `UPDATE legal_document_versions
          SET title_json = $2, body_json = $3, change_summary_json = $4, content_hash = $5,
              requires_reconsent = $6, created_by = $7, created_by_name = $8, updated_at_ms = $9
        WHERE kind = $1 AND status = 'draft'
        RETURNING ${VERSION_COLUMNS}`,
      [
        params.kind,
        params.titleJson,
        params.bodyJson,
        params.changeSummaryJson,
        params.contentHash,
        params.requiresReconsent,
        params.actor.id,
        params.actor.name,
        params.nowMs,
      ],
    );
    if (updated.rows[0]) return toVersionRow(updated.rows[0]);

    // Two people starting a draft of the same kind at once: the unique indexes let one in.
    const inserted = await this.pool.query<VersionSqlRow>(
      `INSERT INTO legal_document_versions (id, created_at_ms, updated_at_ms, kind, version, status,
              title_json, body_json, change_summary_json, content_hash, requires_reconsent,
              created_by, created_by_name)
       SELECT $1, $2, $2, $3, coalesce(max(version), 0) + 1, 'draft', $4, $5, $6, $7, $8, $9, $10
         FROM legal_document_versions WHERE kind = $3
       RETURNING ${VERSION_COLUMNS}`,
      [
        this.nextId(),
        params.nowMs,
        params.kind,
        params.titleJson,
        params.bodyJson,
        params.changeSummaryJson,
        params.contentHash,
        params.requiresReconsent,
        params.actor.id,
        params.actor.name,
      ],
    );
    return toVersionRow(inserted.rows[0]);
  }

  /** Turns a draft into a published version. Returns null when the row is not a draft. */
  async publish(params: {
    readonly id: string;
    readonly effectiveFromMs: UnixMs;
    readonly actor: LegalActor;
    readonly nowMs: UnixMs;
  }): Promise<LegalVersionRow | null> {
    const res = await this.pool.query<VersionSqlRow>(
      `UPDATE legal_document_versions
          SET status = 'published', effective_from_ms = $2, published_at_ms = $3,
              published_by = $4, published_by_name = $5, updated_at_ms = $3
        WHERE id = $1::uuid AND status = 'draft'
        RETURNING ${VERSION_COLUMNS}`,
      [params.id, params.effectiveFromMs, params.nowMs, params.actor.id, params.actor.name],
    );
    const row = res.rows[0];
    return row ? toVersionRow(row) : null;
  }

  /** Takes a published version out of use; consents given to it stay in the registry. */
  async withdraw(params: {
    readonly id: string;
    readonly actor: LegalActor;
    readonly nowMs: UnixMs;
  }): Promise<LegalVersionRow | null> {
    const res = await this.pool.query<VersionSqlRow>(
      `UPDATE legal_document_versions
          SET status = 'withdrawn', withdrawn_at_ms = $2, withdrawn_by = $3, updated_at_ms = $2
        WHERE id = $1::uuid AND status = 'published'
        RETURNING ${VERSION_COLUMNS}`,
      [params.id, params.nowMs, params.actor.id],
    );
    const row = res.rows[0];
    return row ? toVersionRow(row) : null;
  }

  /** Everything one account has accepted, oldest first. */
  async listConsents(accountId: UuidV7): Promise<LegalConsentRow[]> {
    return withPgAccountContext(this.pool, accountId, async (_db, client) => {
      const res = await client.query<{
        id: string;
        document_version_id: string;
        kind: string;
        version: number;
        content_hash: string;
        accepted_at_ms: string;
        locale: string;
        context: LegalConsentContext;
      }>(
        `SELECT id, document_version_id, kind, version, content_hash, accepted_at_ms, locale, context
           FROM legal_consents WHERE account_id = $1::uuid ORDER BY accepted_at_ms, id`,
        [accountId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        documentVersionId: r.document_version_id,
        kind: r.kind,
        version: r.version,
        contentHash: r.content_hash,
        acceptedAtMs: BigInt(r.accepted_at_ms),
        locale: r.locale,
        context: r.context,
      }));
    });
  }

  /**
   * Adds consent rows. A version the account already accepted is left as it was: the first
   * acceptance is the evidence. Returns how many rows were new.
   */
  async recordConsents(
    accountId: UuidV7,
    consents: readonly LegalConsentInput[],
    nowMs: UnixMs,
  ): Promise<number> {
    if (consents.length === 0) return 0;
    return withPgAccountContext(this.pool, accountId, async (_db, client) => {
      let added = 0;
      for (const c of consents) {
        const res = await client.query(
          `INSERT INTO legal_consents (id, created_at_ms, updated_at_ms, account_id,
                  document_version_id, kind, version, content_hash, accepted_at_ms, locale, context,
                  platform, session_id, ip, user_agent)
           VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $2, $8, $9, $10, $11, $12, $13)
           ON CONFLICT (account_id, document_version_id) DO NOTHING`,
          [
            this.nextId(),
            nowMs,
            accountId,
            c.documentVersionId,
            c.kind,
            c.version,
            c.contentHash,
            c.locale,
            c.context,
            c.platform,
            c.sessionId,
            c.ip,
            c.userAgent,
          ],
        );
        added += res.rowCount ?? 0;
      }
      return added;
    });
  }
}
