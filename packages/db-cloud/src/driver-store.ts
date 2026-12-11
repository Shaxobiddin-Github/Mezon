import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgAccountContext } from './connection.js';

export type DriverApplicationStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'blocked';
export type DriverTransport = 'foot' | 'bicycle' | 'scooter' | 'car' | 'taxi';
export type DriverDocumentStatus = 'uploaded' | 'accepted' | 'rejected';
export type DriverActorKind = 'driver' | 'staff';

export interface DriverApplicationRow {
  readonly id: string;
  readonly accountId: string;
  readonly phone: string;
  readonly status: DriverApplicationStatus;
  readonly transport: DriverTransport;
  readonly regionId: string | null;
  readonly fullName: string;
  readonly birthDate: string | null;
  readonly pinfl: string | null;
  readonly detailsJson: string;
  readonly submitCount: number;
  readonly submittedAtMs: number | null;
  readonly decidedAtMs: number | null;
  readonly decidedBy: string | null;
  readonly reasonCode: string | null;
  readonly reasonText: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface DriverDocumentRow {
  readonly id: string;
  readonly applicationId: string;
  readonly accountId: string;
  readonly kind: string;
  readonly status: DriverDocumentStatus;
  readonly documentNumber: string | null;
  readonly issuedOn: string | null;
  readonly expiresOn: string | null;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly reviewedAtMs: number | null;
  readonly reviewedBy: string | null;
  readonly rejectReason: string | null;
  readonly createdAtMs: number;
}

export interface DriverApplicationEventRow {
  readonly action: string;
  readonly fromStatus: DriverApplicationStatus | null;
  readonly toStatus: DriverApplicationStatus | null;
  readonly actorKind: DriverActorKind;
  readonly actorName: string;
  readonly reasonCode: string | null;
  readonly reasonText: string | null;
  readonly documentId: string | null;
  readonly createdAtMs: number;
}

export interface DriverActor {
  readonly kind: DriverActorKind;
  readonly id: string;
  readonly name: string;
}

export interface DriverReviewListRow extends DriverApplicationRow {
  readonly pendingDocuments: number;
}

interface ApplicationSqlRow {
  id: string;
  account_id: string;
  phone: string;
  status: DriverApplicationStatus;
  transport: DriverTransport;
  region_id: string | null;
  full_name: string;
  birth_date: string | null;
  pinfl: string | null;
  details_json: string;
  submit_count: number;
  submitted_at_ms: string | null;
  decided_at_ms: string | null;
  decided_by: string | null;
  reason_code: string | null;
  reason_text: string | null;
  created_at_ms: string;
  updated_at_ms: string;
}

interface DocumentSqlRow {
  id: string;
  application_id: string;
  account_id: string;
  kind: string;
  status: DriverDocumentStatus;
  document_number: string | null;
  issued_on: string | null;
  expires_on: string | null;
  content_type: string;
  size_bytes: number;
  sha256: string;
  reviewed_at_ms: string | null;
  reviewed_by: string | null;
  reject_reason: string | null;
  created_at_ms: string;
}

interface EventSqlRow {
  action: string;
  from_status: DriverApplicationStatus | null;
  to_status: DriverApplicationStatus | null;
  actor_kind: DriverActorKind;
  actor_name: string;
  reason_code: string | null;
  reason_text: string | null;
  document_id: string | null;
  created_at_ms: string;
}

const APPLICATION_COLUMNS = `id, account_id, phone, status, transport, region_id, full_name,
  birth_date, pinfl, details_json, submit_count, submitted_at_ms, decided_at_ms, decided_by,
  reason_code, reason_text, created_at_ms, updated_at_ms`;

const DOCUMENT_COLUMNS = `id, application_id, account_id, kind, status, document_number, issued_on,
  expires_on, content_type, size_bytes, sha256, reviewed_at_ms, reviewed_by, reject_reason,
  created_at_ms`;

const EVENT_COLUMNS = `action, from_status, to_status, actor_kind, actor_name, reason_code,
  reason_text, document_id, created_at_ms`;

const num = (v: string | null): number | null => (v === null ? null : Number(v));

function toApplication(r: ApplicationSqlRow): DriverApplicationRow {
  return {
    id: r.id,
    accountId: r.account_id,
    phone: r.phone,
    status: r.status,
    transport: r.transport,
    regionId: r.region_id,
    fullName: r.full_name,
    birthDate: r.birth_date,
    pinfl: r.pinfl,
    detailsJson: r.details_json,
    submitCount: Number(r.submit_count),
    submittedAtMs: num(r.submitted_at_ms),
    decidedAtMs: num(r.decided_at_ms),
    decidedBy: r.decided_by,
    reasonCode: r.reason_code,
    reasonText: r.reason_text,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function toDocument(r: DocumentSqlRow): DriverDocumentRow {
  return {
    id: r.id,
    applicationId: r.application_id,
    accountId: r.account_id,
    kind: r.kind,
    status: r.status,
    documentNumber: r.document_number,
    issuedOn: r.issued_on,
    expiresOn: r.expires_on,
    contentType: r.content_type,
    sizeBytes: Number(r.size_bytes),
    sha256: r.sha256,
    reviewedAtMs: num(r.reviewed_at_ms),
    reviewedBy: r.reviewed_by,
    rejectReason: r.reject_reason,
    createdAtMs: Number(r.created_at_ms),
  };
}

function toEvent(r: EventSqlRow): DriverApplicationEventRow {
  return {
    action: r.action,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    actorKind: r.actor_kind,
    actorName: r.actor_name,
    reasonCode: r.reason_code,
    reasonText: r.reason_text,
    documentId: r.document_id,
    createdAtMs: Number(r.created_at_ms),
  };
}

async function appendEvent(
  client: pg.PoolClient,
  e: {
    readonly id: UuidV7;
    readonly applicationId: string;
    readonly accountId: string;
    readonly action: string;
    readonly fromStatus: DriverApplicationStatus | null;
    readonly toStatus: DriverApplicationStatus | null;
    readonly actor: DriverActor;
    readonly reasonCode?: string | null;
    readonly reasonText?: string | null;
    readonly documentId?: string | null;
    readonly nowMs: UnixMs;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO driver_application_events (id, created_at_ms, updated_at_ms, application_id,
        account_id, action, from_status, to_status, actor_kind, actor_id, actor_name, reason_code,
        reason_text, document_id)
     VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      e.id,
      String(e.nowMs),
      e.applicationId,
      e.accountId,
      e.action,
      e.fromStatus,
      e.toStatus,
      e.actor.kind,
      e.actor.id,
      e.actor.name.slice(0, 200),
      e.reasonCode ?? null,
      e.reasonText ?? null,
      e.documentId ?? null,
    ],
  );
}

async function readDocuments(
  client: pg.Pool | pg.PoolClient,
  applicationId: string,
): Promise<DriverDocumentRow[]> {
  const res = await client.query<DocumentSqlRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM driver_documents
      WHERE application_id = $1 AND superseded_at_ms IS NULL ORDER BY kind`,
    [applicationId],
  );
  return res.rows.map(toDocument);
}

async function readEvents(
  client: pg.Pool | pg.PoolClient,
  applicationId: string,
): Promise<DriverApplicationEventRow[]> {
  const res = await client.query<EventSqlRow>(
    `SELECT ${EVENT_COLUMNS} FROM driver_application_events
      WHERE application_id = $1 ORDER BY created_at_ms DESC, id DESC LIMIT 200`,
    [applicationId],
  );
  return res.rows.map(toEvent);
}

export interface DriverApplicationBundle {
  readonly application: DriverApplicationRow;
  readonly documents: readonly DriverDocumentRow[];
  readonly events: readonly DriverApplicationEventRow[];
}

/**
 * The driver's own side of registration. Every call runs inside `withPgAccountContext`, so the
 * runtime role reaches only the rows of the account it was given.
 */
export class CloudDriverStore {
  constructor(private readonly pool: pg.Pool) {}

  async regionExists(regionId: string): Promise<boolean> {
    const res = await this.pool.query('SELECT 1 FROM platform_regions WHERE id = $1::uuid', [
      regionId,
    ]);
    return res.rows.length > 0;
  }

  async getBundle(accountId: UuidV7): Promise<DriverApplicationBundle | null> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const res = await client.query<ApplicationSqlRow>(
        `SELECT ${APPLICATION_COLUMNS} FROM driver_applications WHERE account_id = $1`,
        [accountId],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        application: toApplication(row),
        documents: await readDocuments(client, row.id),
        events: await readEvents(client, row.id),
      };
    });
  }

  /**
   * Creates the application or changes it while it is still the driver's to edit (`draft` or
   * `rejected`). Returns null when it is with staff or already decided.
   */
  async saveApplication(params: {
    readonly idIfNew: UuidV7;
    readonly accountId: UuidV7;
    readonly phone: string;
    readonly transport: DriverTransport;
    readonly regionId: string | null;
    readonly fullName: string;
    readonly birthDate: string | null;
    readonly pinfl: string | null;
    readonly detailsJson: string;
    readonly nowMs: UnixMs;
  }): Promise<DriverApplicationRow | null> {
    return withPgAccountContext(this.pool, params.accountId, async (_tx, client) => {
      const res = await client.query<ApplicationSqlRow>(
        `INSERT INTO driver_applications (id, created_at_ms, updated_at_ms, account_id, phone,
            status, transport, region_id, full_name, birth_date, pinfl, details_json)
         VALUES ($1, $2, $2, $3, $4, 'draft', $5, $6, $7, $8, $9, $10)
         ON CONFLICT (account_id) DO UPDATE
            SET phone = EXCLUDED.phone, transport = EXCLUDED.transport,
                region_id = EXCLUDED.region_id, full_name = EXCLUDED.full_name,
                birth_date = EXCLUDED.birth_date, pinfl = EXCLUDED.pinfl,
                details_json = EXCLUDED.details_json, updated_at_ms = EXCLUDED.updated_at_ms
          WHERE driver_applications.status IN ('draft', 'rejected')
         RETURNING ${APPLICATION_COLUMNS}`,
        [
          params.idIfNew,
          String(params.nowMs),
          params.accountId,
          params.phone,
          params.transport,
          params.regionId,
          params.fullName,
          params.birthDate,
          params.pinfl,
          params.detailsJson,
        ],
      );
      return res.rows[0] ? toApplication(res.rows[0]) : null;
    });
  }

  /** Stores a file and makes it the current document of its kind. */
  async addDocument(params: {
    readonly id: UuidV7;
    readonly eventId: UuidV7;
    readonly applicationId: string;
    readonly accountId: UuidV7;
    readonly kind: string;
    readonly documentNumber: string | null;
    readonly issuedOn: string | null;
    readonly expiresOn: string | null;
    readonly contentType: string;
    readonly sizeBytes: number;
    readonly sha256: string;
    readonly contentSealed: string;
    readonly actorName: string;
    readonly nowMs: UnixMs;
  }): Promise<DriverDocumentRow> {
    return withPgAccountContext(this.pool, params.accountId, async (_tx, client) => {
      const now = String(params.nowMs);
      await client.query(
        `UPDATE driver_documents SET superseded_at_ms = $3, updated_at_ms = $3
          WHERE application_id = $1 AND kind = $2 AND superseded_at_ms IS NULL`,
        [params.applicationId, params.kind, now],
      );
      const res = await client.query<DocumentSqlRow>(
        `INSERT INTO driver_documents (id, created_at_ms, updated_at_ms, application_id, account_id,
            kind, status, document_number, issued_on, expires_on, content_type, size_bytes, sha256)
         VALUES ($1, $2, $2, $3, $4, $5, 'uploaded', $6, $7, $8, $9, $10, $11)
         RETURNING ${DOCUMENT_COLUMNS}`,
        [
          params.id,
          now,
          params.applicationId,
          params.accountId,
          params.kind,
          params.documentNumber,
          params.issuedOn,
          params.expiresOn,
          params.contentType,
          params.sizeBytes,
          params.sha256,
        ],
      );
      await client.query(
        `INSERT INTO driver_document_files (id, created_at_ms, updated_at_ms, account_id, content_sealed)
         VALUES ($1, $2, $2, $3, $4)`,
        [params.id, now, params.accountId, params.contentSealed],
      );
      await appendEvent(client, {
        id: params.eventId,
        applicationId: params.applicationId,
        accountId: params.accountId,
        action: 'document_uploaded',
        fromStatus: null,
        toStatus: null,
        actor: { kind: 'driver', id: params.accountId, name: params.actorName },
        reasonCode: params.kind,
        documentId: params.id,
        nowMs: params.nowMs,
      });
      return toDocument(res.rows[0]);
    });
  }

  /** Sends the application to staff. Returns null when it is not the driver's to send. */
  async submit(params: {
    readonly accountId: UuidV7;
    readonly eventId: UuidV7;
    readonly actorName: string;
    readonly nowMs: UnixMs;
  }): Promise<DriverApplicationRow | null> {
    return withPgAccountContext(this.pool, params.accountId, async (_tx, client) => {
      const before = await client.query<{ id: string; status: DriverApplicationStatus }>(
        `SELECT id, status FROM driver_applications WHERE account_id = $1 FOR UPDATE`,
        [params.accountId],
      );
      const current = before.rows[0];
      if (!current || (current.status !== 'draft' && current.status !== 'rejected')) return null;
      const res = await client.query<ApplicationSqlRow>(
        `UPDATE driver_applications
            SET status = 'submitted', submit_count = submit_count + 1, submitted_at_ms = $2,
                updated_at_ms = $2, reason_code = NULL, reason_text = NULL
          WHERE id = $1 RETURNING ${APPLICATION_COLUMNS}`,
        [current.id, String(params.nowMs)],
      );
      await appendEvent(client, {
        id: params.eventId,
        applicationId: current.id,
        accountId: params.accountId,
        action: 'submitted',
        fromStatus: current.status,
        toStatus: 'submitted',
        actor: { kind: 'driver', id: params.accountId, name: params.actorName },
        nowMs: params.nowMs,
      });
      return toApplication(res.rows[0]);
    });
  }
}

async function inTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

/** `%` and `_` typed by the operator are searched literally. */
function likePattern(search: string): string {
  return `%${search.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export type DriverDecisionResult =
  | { readonly ok: true; readonly application: DriverApplicationRow }
  | { readonly ok: false; readonly reason: 'not_found' | 'wrong_status' };

/**
 * The staff side of driver registration. Runs on the platform pool as `mezon_platform`, the only
 * role that sees every driver's application.
 */
export class DriverReviewStore {
  constructor(private readonly pool: pg.Pool) {}

  /** Newest change first. `beforeMs` pages backwards; at most 100 rows per call. */
  async list(params: {
    readonly status: DriverApplicationStatus | null;
    readonly regionId: string | null;
    readonly search: string | null;
    readonly beforeMs: number | null;
    readonly limit: number;
  }): Promise<DriverReviewListRow[]> {
    const res = await this.pool.query<ApplicationSqlRow & { pending_documents: string }>(
      `SELECT ${APPLICATION_COLUMNS},
              (SELECT count(*) FROM driver_documents d
                WHERE d.application_id = a.id AND d.superseded_at_ms IS NULL
                  AND d.status = 'uploaded') AS pending_documents
         FROM driver_applications a
        WHERE ($1::text IS NULL OR a.status = $1)
          AND ($2::uuid IS NULL OR a.region_id = $2)
          AND ($3::text IS NULL OR lower(a.full_name) LIKE $3 OR a.phone LIKE $3 OR a.pinfl LIKE $3)
          AND ($4::bigint IS NULL OR a.updated_at_ms < $4)
          AND a.status <> 'draft'
        ORDER BY a.updated_at_ms DESC, a.id DESC
        LIMIT $5`,
      [
        params.status,
        params.regionId,
        params.search ? likePattern(params.search) : null,
        params.beforeMs === null ? null : String(params.beforeMs),
        Math.min(Math.max(params.limit, 1), 100),
      ],
    );
    return res.rows.map((r) => ({
      ...toApplication(r),
      pendingDocuments: Number(r.pending_documents),
    }));
  }

  async getBundle(applicationId: UuidV7): Promise<DriverApplicationBundle | null> {
    const res = await this.pool.query<ApplicationSqlRow>(
      `SELECT ${APPLICATION_COLUMNS} FROM driver_applications WHERE id = $1`,
      [applicationId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      application: toApplication(row),
      documents: await readDocuments(this.pool, row.id),
      events: await readEvents(this.pool, row.id),
    };
  }

  async getDocument(documentId: UuidV7): Promise<DriverDocumentRow | null> {
    const res = await this.pool.query<DocumentSqlRow>(
      `SELECT ${DOCUMENT_COLUMNS} FROM driver_documents WHERE id = $1`,
      [documentId],
    );
    return res.rows[0] ? toDocument(res.rows[0]) : null;
  }

  async getDocumentFile(documentId: UuidV7): Promise<string | null> {
    const res = await this.pool.query<{ content_sealed: string }>(
      `SELECT content_sealed FROM driver_document_files WHERE id = $1`,
      [documentId],
    );
    return res.rows[0]?.content_sealed ?? null;
  }

  /** Another person's application that is approved or blocked with the same JShShIR. */
  async findPinflHolder(pinfl: string, exceptAccountId: string): Promise<string | null> {
    const res = await this.pool.query<{ id: string }>(
      `SELECT id FROM driver_applications
        WHERE pinfl = $1 AND account_id <> $2 AND status IN ('approved', 'blocked') LIMIT 1`,
      [pinfl, exceptAccountId],
    );
    return res.rows[0]?.id ?? null;
  }

  /** Accepts or rejects the current document of its kind; an old version cannot be reviewed. */
  async reviewDocument(params: {
    readonly documentId: UuidV7;
    readonly eventId: UuidV7;
    readonly accept: boolean;
    readonly reason: string | null;
    readonly actor: DriverActor;
    readonly nowMs: UnixMs;
  }): Promise<DriverDocumentRow | null> {
    return inTransaction(this.pool, async (client) => {
      const res = await client.query<DocumentSqlRow>(
        `UPDATE driver_documents
            SET status = $2, reject_reason = $3, reviewed_at_ms = $4, reviewed_by = $5,
                updated_at_ms = $4
          WHERE id = $1 AND superseded_at_ms IS NULL RETURNING ${DOCUMENT_COLUMNS}`,
        [
          params.documentId,
          params.accept ? 'accepted' : 'rejected',
          params.accept ? null : params.reason,
          String(params.nowMs),
          params.actor.name.slice(0, 200),
        ],
      );
      const row = res.rows[0];
      if (!row) return null;
      await appendEvent(client, {
        id: params.eventId,
        applicationId: row.application_id,
        accountId: row.account_id,
        action: params.accept ? 'document_accepted' : 'document_rejected',
        fromStatus: null,
        toStatus: null,
        actor: params.actor,
        reasonCode: row.kind,
        reasonText: params.accept ? null : params.reason,
        documentId: row.id,
        nowMs: params.nowMs,
      });
      return toDocument(row);
    });
  }

  /**
   * Moves an application from one of `from` to `to` and writes the history row. With
   * `membership` the account's driver role is created or set to that status in the same
   * transaction, so the role and the application never disagree.
   */
  async decide(params: {
    readonly applicationId: UuidV7;
    readonly eventId: UuidV7;
    readonly action: string;
    readonly from: readonly DriverApplicationStatus[];
    readonly to: DriverApplicationStatus;
    readonly reasonCode: string | null;
    readonly reasonText: string | null;
    readonly actor: DriverActor;
    readonly membership: {
      readonly idIfNew: UuidV7;
      readonly status: 'active' | 'blocked';
    } | null;
    readonly nowMs: UnixMs;
  }): Promise<DriverDecisionResult> {
    return inTransaction(this.pool, async (client) => {
      const before = await client.query<{
        account_id: string;
        status: DriverApplicationStatus;
        region_id: string | null;
      }>(`SELECT account_id, status, region_id FROM driver_applications WHERE id = $1 FOR UPDATE`, [
        params.applicationId,
      ]);
      const current = before.rows[0];
      if (!current) return { ok: false, reason: 'not_found' };
      if (!params.from.includes(current.status)) return { ok: false, reason: 'wrong_status' };
      const now = String(params.nowMs);
      const res = await client.query<ApplicationSqlRow>(
        `UPDATE driver_applications
            SET status = $2, decided_at_ms = $3, decided_by = $4, reason_code = $5,
                reason_text = $6, updated_at_ms = $3
          WHERE id = $1 RETURNING ${APPLICATION_COLUMNS}`,
        [
          params.applicationId,
          params.to,
          now,
          params.actor.name.slice(0, 200),
          params.reasonCode,
          params.reasonText,
        ],
      );
      if (params.membership) {
        const updated = await client.query(
          `UPDATE account_memberships SET status = $2, updated_at_ms = $3
            WHERE account_id = $1 AND kind = 'driver'`,
          [current.account_id, params.membership.status, now],
        );
        if ((updated.rowCount ?? 0) === 0) {
          await client.query(
            `INSERT INTO account_memberships (id, created_at_ms, updated_at_ms, account_id, kind,
                status, region_id)
             VALUES ($1, $2, $2, $3, 'driver', $4, $5)`,
            [
              params.membership.idIfNew,
              now,
              current.account_id,
              params.membership.status,
              current.region_id,
            ],
          );
        }
      }
      await appendEvent(client, {
        id: params.eventId,
        applicationId: params.applicationId,
        accountId: current.account_id,
        action: params.action,
        fromStatus: current.status,
        toStatus: params.to,
        actor: params.actor,
        reasonCode: params.reasonCode,
        reasonText: params.reasonText,
        nowMs: params.nowMs,
      });
      return { ok: true, application: toApplication(res.rows[0]) };
    });
  }
}
