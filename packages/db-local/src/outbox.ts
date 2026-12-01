import {
  type OutboxEntityClass,
  type OutboxPushStatus,
  type OutboxRepository,
  type PersistedOutboxRecord,
  type UnixMs,
  type UuidV7,
  parseHlc,
  parseUuidV7,
  serializeHlc,
  unixMsFromBigInt,
} from '@mezon/domain';
import type Database from 'better-sqlite3';
import { and, asc, eq, isNull, like } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { type SqliteSessionDbAccess, advanceDeviceSeqAndStateSync } from './device-state.js';
import { localOutbox, localSyncConflicts } from './schema/index.js';

export function serializeOutboxJsonValue(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Outbox payload cannot serialize non-finite number: ${String(value)}`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => serializeOutboxJsonValue(item));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = serializeOutboxJsonValue(v);
      }
    }
    return out;
  }
  throw new TypeError(`Unsupported value type in outbox payload: ${typeof value}`);
}

export function serializeOutboxPayload(payload: Record<string, unknown>): string {
  return JSON.stringify(serializeOutboxJsonValue(payload));
}

export interface AppendOutboxEventParams {
  readonly eventId: UuidV7;
  readonly organizationId: UuidV7;
  readonly storeId: UuidV7 | null;
  readonly deviceId: UuidV7;
  readonly hlc: string;
  readonly uuidMs: UnixMs;
  readonly nowMs: UnixMs;
  readonly type: string;
  readonly entity: string;
  readonly entityId: UuidV7;
  readonly entityClass: OutboxEntityClass;
  readonly schemaVersion: number;
  readonly payload: Record<string, unknown>;
}

export interface AppendOutboxResult {
  readonly eventId: UuidV7;
  readonly deviceSeq: bigint;
  readonly hlc: string;
}

/**
 * Atomically allocates the next gapless `deviceSeq` in `local_device_state`, updates `last_hlc`
 * and `last_uuid_ms`, and inserts the event envelope into `local_outbox` (`id = eventId`).
 */
export function appendOutboxEventSync(
  sqlite: Database.Database,
  db: BetterSQLite3Database,
  params: AppendOutboxEventParams,
): AppendOutboxResult {
  if (!sqlite.inTransaction) {
    throw new Error('appendOutboxEventSync requires an active SQLite transaction');
  }
  if (!Number.isSafeInteger(params.schemaVersion) || params.schemaVersion < 1) {
    throw new RangeError(
      `schemaVersion must be a positive safe integer, got ${params.schemaVersion}`,
    );
  }
  if (typeof params.type !== 'string' || params.type.length === 0) {
    throw new TypeError('Outbox event type must be a non-empty string');
  }
  if (typeof params.entity !== 'string' || params.entity.length === 0) {
    throw new TypeError('Outbox entity name must be a non-empty string');
  }

  const validEventId = parseUuidV7(params.eventId);
  const validOrgId = parseUuidV7(params.organizationId);
  const validStoreId = params.storeId !== null ? parseUuidV7(params.storeId) : null;
  const validDeviceId = parseUuidV7(params.deviceId);
  const validEntityId = parseUuidV7(params.entityId);
  const canonicalHlc = serializeHlc(parseHlc(params.hlc));
  const validUuidMs = unixMsFromBigInt(params.uuidMs);
  const validNowMs = unixMsFromBigInt(params.nowMs);
  const payloadJson = serializeOutboxPayload(params.payload);

  const deviceSeq = advanceDeviceSeqAndStateSync(sqlite, {
    deviceId: validDeviceId,
    hlc: canonicalHlc,
    uuidMs: validUuidMs,
    updatedAtMs: validNowMs,
  });

  db.insert(localOutbox)
    .values({
      id: validEventId,
      organizationId: validOrgId,
      storeId: validStoreId,
      deviceId: validDeviceId,
      deviceSeq,
      hlc: canonicalHlc,
      type: params.type,
      entity: params.entity,
      entityId: validEntityId,
      entityClass: params.entityClass,
      schemaVersion: params.schemaVersion,
      payload: payloadJson,
      status: 'pending',
      attempts: 0,
      lastError: null,
      pushedAtMs: null,
      createdAtMs: validNowMs,
      updatedAtMs: validNowMs,
    })
    .run();

  return {
    eventId: validEventId,
    deviceSeq,
    hlc: canonicalHlc,
  };
}

function parseOutboxClass(raw: string): OutboxEntityClass {
  if (raw === 'FACT' || raw === 'ATTR' || raw === 'MONOTONE') {
    return raw;
  }
  throw new TypeError(`Invalid outbox entity class stored in SQLite: "${raw}"`);
}

function parseOutboxStatus(raw: string): OutboxPushStatus {
  if (raw === 'pending' || raw === 'acked' || raw === 'rejected') {
    return raw;
  }
  throw new TypeError(`Invalid outbox push status stored in SQLite: "${raw}"`);
}

function parseOutboxPayload(rawJson: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(rawJson);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TypeError('Stored outbox payload JSON must decode to a plain object');
  }
  return parsed as Record<string, unknown>;
}

function mapOutboxRow(row: typeof localOutbox.$inferSelect): PersistedOutboxRecord {
  return {
    eventId: row.id,
    organizationId: row.organizationId,
    storeId: row.storeId ?? null,
    deviceId: row.deviceId,
    deviceSeq: row.deviceSeq,
    hlc: row.hlc,
    type: row.type,
    entity: row.entity,
    entityId: row.entityId,
    class: parseOutboxClass(row.entityClass),
    schemaVersion: row.schemaVersion,
    payload: parseOutboxPayload(row.payload),
    status: parseOutboxStatus(row.status),
    attempts: row.attempts,
    lastError: row.lastError ?? null,
    pushedAtMs: row.pushedAtMs ?? null,
    createdAtMs: row.createdAtMs,
    updatedAtMs: row.updatedAtMs,
  };
}

export function listAllOutboxRecordsSync(
  db: BetterSQLite3Database,
): readonly PersistedOutboxRecord[] {
  return db.select().from(localOutbox).orderBy(asc(localOutbox.deviceSeq)).all().map(mapOutboxRow);
}

const OUTBOX_DEBUG_REDACTED_KEYS = new Set<string>([
  'pin',
  'newPin',
  'pinHash',
  'token',
  'accessToken',
  'tokenHash',
  'password',
  'secret',
  'fullName',
  'full_name',
  'nameSearch',
  'name_search',
  'phone',
  'phoneNormalized',
  'phone_normalized',
  'phoneDigits',
  'phone_digits',
  'customerName',
  'customerPhone',
  'customerNote',
  'supplierName',
  'supplier_name',
  'contactPerson',
  'contact_person',
  'supplierPhone',
  'supplierNote',
  'tin',
  'note',
]);

const SUPPLIER_ENTITY_DEBUG_REDACTED_KEYS = new Set<string>(['name', 'nameSearch', 'name_search']);

/**
 * Redacts PII (customer/supplier names, contacts, TINs, phones, notes) and secrets recursively
 * before writing any outbox record to debug logs, crash diagnostics, or support bundles while
 * leaving the persisted sync envelope untouched.
 */
export function redactOutboxPayloadForDebug(
  value: unknown,
  extraRedactedKeys?: ReadonlySet<string>,
): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'string') {
    return /^\+[1-9]\d{7,14}$/.test(value) ? '[Redacted]' : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactOutboxPayloadForDebug(item, extraRedactedKeys));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (OUTBOX_DEBUG_REDACTED_KEYS.has(k) || extraRedactedKeys?.has(k) === true) {
        out[k] = v === null || v === undefined ? v : '[Redacted]';
      } else {
        out[k] = redactOutboxPayloadForDebug(v, extraRedactedKeys);
      }
    }
    return out;
  }
  return '[Redacted]';
}

export function formatOutboxRecordForDebug(record: PersistedOutboxRecord): string {
  const extraKeys = record.entity === 'suppliers' ? SUPPLIER_ENTITY_DEBUG_REDACTED_KEYS : undefined;
  return JSON.stringify({
    eventId: record.eventId,
    organizationId: record.organizationId,
    storeId: record.storeId,
    deviceId: record.deviceId,
    deviceSeq: record.deviceSeq.toString(),
    hlc: record.hlc,
    type: record.type,
    entity: record.entity,
    entityId: record.entityId,
    class: record.class,
    schemaVersion: record.schemaVersion,
    status: record.status,
    attempts: record.attempts,
    payload: redactOutboxPayloadForDebug(record.payload, extraKeys),
  });
}

export class SqliteOutboxRepository implements OutboxRepository<SqliteSessionDbAccess> {
  listPending(
    session: SqliteSessionDbAccess,
    limit: number = 100,
  ): Promise<readonly PersistedOutboxRecord[]> {
    session.assertOpen();
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError(
        `Outbox listPending limit must be a positive safe integer, got ${limit}`,
      );
    }
    const rows = session.db
      .select()
      .from(localOutbox)
      .where(eq(localOutbox.status, 'pending'))
      .orderBy(asc(localOutbox.deviceSeq))
      .limit(limit)
      .all();

    return Promise.resolve(rows.map(mapOutboxRow));
  }
}

export function markOutboxAckedSync(
  db: BetterSQLite3Database,
  eventId: UuidV7,
  nowMs: UnixMs,
): void {
  db.update(localOutbox)
    .set({
      status: 'acked',
      pushedAtMs: nowMs,
      updatedAtMs: nowMs,
    })
    .where(eq(localOutbox.id, eventId))
    .run();
}

export function markOutboxRejectedSync(
  db: BetterSQLite3Database,
  eventId: UuidV7,
  error: string,
  nowMs: UnixMs,
): void {
  db.update(localOutbox)
    .set({
      status: 'rejected',
      lastError: error,
      updatedAtMs: nowMs,
    })
    .where(eq(localOutbox.id, eventId))
    .run();
}

export function markOutboxRetrySync(
  db: BetterSQLite3Database,
  eventId: UuidV7,
  error: string,
  nowMs: UnixMs,
): void {
  const existing = db
    .select({ attempts: localOutbox.attempts })
    .from(localOutbox)
    .where(eq(localOutbox.id, eventId))
    .get();

  const nextAttempts = (existing?.attempts ?? 0) + 1;
  db.update(localOutbox)
    .set({
      attempts: nextAttempts,
      lastError: error,
      updatedAtMs: nowMs,
    })
    .where(eq(localOutbox.id, eventId))
    .run();
}

export interface RecordSyncConflictParams {
  readonly id: UuidV7;
  readonly organizationId: UuidV7;
  readonly storeId: UuidV7 | null;
  readonly eventId: UuidV7;
  readonly entity: string;
  readonly entityId: UuidV7;
  readonly reason: string;
  readonly error?: string | null;
  readonly payload: Record<string, unknown> | string;
  readonly nowMs: UnixMs;
}

export function recordSyncConflictSync(
  db: BetterSQLite3Database,
  params: RecordSyncConflictParams,
): void {
  const payloadStr =
    typeof params.payload === 'string'
      ? params.payload
      : JSON.stringify(serializeOutboxJsonValue(params.payload));

  db.insert(localSyncConflicts)
    .values({
      id: params.id,
      organizationId: params.organizationId,
      storeId: params.storeId,
      eventId: params.eventId,
      entity: params.entity,
      entityId: params.entityId,
      reason: params.reason,
      error: params.error ?? null,
      payload: payloadStr,
      resolvedAtMs: null,
      createdAtMs: params.nowMs,
      updatedAtMs: params.nowMs,
    })
    .run();
}

export function listSyncConflictsSync(
  db: BetterSQLite3Database,
  limit: number = 100,
): readonly (typeof localSyncConflicts.$inferSelect)[] {
  return db
    .select()
    .from(localSyncConflicts)
    .orderBy(asc(localSyncConflicts.createdAtMs))
    .limit(limit)
    .all();
}

export class SqliteOutboxSyncStore {
  constructor(private readonly connection: { db: BetterSQLite3Database }) {}

  getPendingBatch(limit: number = 100): readonly PersistedOutboxRecord[] {
    return this.connection.db
      .select()
      .from(localOutbox)
      .where(eq(localOutbox.status, 'pending'))
      .orderBy(asc(localOutbox.deviceSeq))
      .limit(limit)
      .all()
      .map(mapOutboxRow);
  }

  markAcked(eventId: UuidV7, nowMs: UnixMs): void {
    markOutboxAckedSync(this.connection.db, eventId, nowMs);
  }

  markRejected(eventId: UuidV7, error: string, nowMs: UnixMs): void {
    markOutboxRejectedSync(this.connection.db, eventId, error, nowMs);
  }

  markRetry(eventId: UuidV7, error: string, nowMs: UnixMs): void {
    markOutboxRetrySync(this.connection.db, eventId, error, nowMs);
  }

  recordConflict(params: Omit<RecordSyncConflictParams, 'nowMs'>, nowMs: UnixMs): void {
    recordSyncConflictSync(this.connection.db, { ...params, nowMs });
  }

  listConflicts(limit: number = 100): readonly (typeof localSyncConflicts.$inferSelect)[] {
    return listSyncConflictsSync(this.connection.db, limit);
  }

  /**
   * C30: events the cloud refused only because the hub sent its own organization/store ids (before
   * the ids were translated at the sync boundary) go back to the queue with the same event id, and
   * their conflicts close as `auto`. Returns how many events were queued again.
   */
  requeueTenantMismatch(nowMs: UnixMs): number {
    return this.connection.db.transaction((tx) => {
      const requeued = tx
        .update(localOutbox)
        .set({ status: 'pending', lastError: null, updatedAtMs: nowMs })
        .where(
          and(eq(localOutbox.status, 'rejected'), like(localOutbox.lastError, 'TENANT_MISMATCH:%')),
        )
        .run().changes;
      tx.update(localSyncConflicts)
        .set({ resolvedAtMs: nowMs, resolution: 'auto', updatedAtMs: nowMs })
        .where(
          and(
            eq(localSyncConflicts.reason, 'TENANT_MISMATCH'),
            isNull(localSyncConflicts.resolvedAtMs),
          ),
        )
        .run();
      return requeued;
    });
  }
}
