import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';

export type MessageLogCategory = 'security' | 'transactional' | 'marketing';
export type MessageLogStatus = 'pending' | 'sent' | 'delivered' | 'failed' | 'held' | 'rejected';

export interface MessageLogEntry {
  readonly category: MessageLogCategory;
  readonly channel: string;
  readonly templateKey: string;
  readonly locale: string;
  readonly accountId: string | null;
  readonly recipientKey: string;
  readonly addressHint: string;
  readonly regionId: string | null;
  readonly nowMs: UnixMs;
}

export interface MessageLogRow {
  readonly id: string;
  readonly category: MessageLogCategory;
  readonly channel: string;
  readonly templateKey: string;
  readonly locale: string;
  readonly accountId: string | null;
  readonly recipientKey: string;
  readonly addressHint: string;
  readonly status: MessageLogStatus;
  readonly reason: string | null;
  readonly notBeforeMs: bigint | null;
  readonly providerMessageId: string | null;
  readonly error: string | null;
  readonly createdAtMs: bigint;
  readonly sentAtMs: bigint | null;
  readonly deliveredAtMs: bigint | null;
}

/** A limit on how many messages of the entry's category one recipient gets in a period. */
export interface MessageCap {
  readonly max: number;
  /** Start of the period. */
  readonly sinceMs: UnixMs;
  /**
   * A send still in flight counts towards the limit only if it started after this moment, so
   * a row left `pending` by a crashed process stops blocking the recipient.
   */
  readonly pendingSinceMs: UnixMs;
}

export type MessageReservation =
  | { readonly kind: 'reserved'; readonly id: string }
  | { readonly kind: 'duplicate'; readonly id: string; readonly status: MessageLogStatus }
  | { readonly kind: 'cap_reached' };

interface MessageSqlRow {
  id: string;
  category: MessageLogCategory;
  channel: string;
  template_key: string;
  locale: string;
  account_id: string | null;
  recipient_key: string;
  address_hint: string;
  status: MessageLogStatus;
  reason: string | null;
  not_before_ms: string | null;
  provider_message_id: string | null;
  error: string | null;
  created_at_ms: string;
  sent_at_ms: string | null;
  delivered_at_ms: string | null;
}

const COLUMNS = `id, category, channel, template_key, locale, account_id, recipient_key,
  address_hint, status, reason, not_before_ms, provider_message_id, error, created_at_ms,
  sent_at_ms, delivered_at_ms`;

const INSERT = `INSERT INTO message_log (id, created_at_ms, updated_at_ms, category, channel,
        template_key, locale, account_id, recipient_key, address_hint, region_id, status, reason,
        not_before_ms, idempotency_key)
 VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`;

const big = (value: string | null): bigint | null => (value === null ? null : BigInt(value));

function toRow(r: MessageSqlRow): MessageLogRow {
  return {
    id: r.id,
    category: r.category,
    channel: r.channel,
    templateKey: r.template_key,
    locale: r.locale,
    accountId: r.account_id,
    recipientKey: r.recipient_key,
    addressHint: r.address_hint,
    status: r.status,
    reason: r.reason,
    notBeforeMs: big(r.not_before_ms),
    providerMessageId: r.provider_message_id,
    error: r.error,
    createdAtMs: BigInt(r.created_at_ms),
    sentAtMs: big(r.sent_at_ms),
    deliveredAtMs: big(r.delivered_at_ms),
  };
}

const MAX_ERROR_LENGTH = 500;

/** Storage of the message send log (specification section 12.2). */
export class CloudMessageLogStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  private params(
    id: string,
    entry: MessageLogEntry,
    status: MessageLogStatus,
    reason: string | null,
    notBeforeMs: UnixMs | null,
    idempotencyKey: string | null,
  ): unknown[] {
    return [
      id,
      entry.nowMs,
      entry.category,
      entry.channel,
      entry.templateKey,
      entry.locale,
      entry.accountId,
      entry.recipientKey,
      entry.addressHint,
      entry.regionId,
      status,
      reason,
      notBeforeMs,
      idempotencyKey,
    ];
  }

  /**
   * Claims the right to send: writes a `pending` row, unless the same idempotency key was
   * already used by a message that went out, or the recipient's limit is reached. The limit is
   * counted and the row written under one per-recipient lock, so two servers sending at the
   * same moment cannot both slip under it.
   */
  async reserve(
    entry: MessageLogEntry,
    options: { readonly idempotencyKey?: string | null; readonly cap?: MessageCap } = {},
  ): Promise<MessageReservation> {
    const id = this.nextId();
    const idempotencyKey = options.idempotencyKey ?? null;
    const cap = options.cap;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (cap) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `message_cap:${entry.recipientKey}`,
        ]);
        const counted = await client.query<{ n: string }>(
          `SELECT count(*) AS n FROM message_log
            WHERE recipient_key = $1 AND category = $2 AND created_at_ms >= $3
              AND (status IN ('sent', 'delivered')
                   OR (status = 'pending' AND created_at_ms >= $4))`,
          [entry.recipientKey, entry.category, cap.sinceMs, cap.pendingSinceMs],
        );
        if (Number(counted.rows[0]?.n ?? 0) >= cap.max) {
          await client.query('ROLLBACK');
          return { kind: 'cap_reached' };
        }
      }
      const inserted = await client.query(
        `${INSERT}
         ON CONFLICT (idempotency_key)
           WHERE idempotency_key IS NOT NULL AND status IN ('pending', 'sent', 'delivered')
         DO NOTHING`,
        this.params(id, entry, 'pending', null, null, idempotencyKey),
      );
      await client.query('COMMIT');
      if ((inserted.rowCount ?? 0) > 0) return { kind: 'reserved', id };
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
    const existing = await this.pool.query<{ id: string; status: MessageLogStatus }>(
      `SELECT id, status FROM message_log
        WHERE idempotency_key = $1 AND status IN ('pending', 'sent', 'delivered')`,
      [idempotencyKey],
    );
    const row = existing.rows[0];
    // The other attempt failed between our insert and this read: its key is free again.
    if (!row) return this.reserve(entry, options);
    return { kind: 'duplicate', id: row.id, status: row.status };
  }

  /** Writes down a message that was not sent: held by quiet hours or refused by a rule. */
  async recordUnsent(
    entry: MessageLogEntry,
    outcome: {
      readonly status: 'held' | 'rejected';
      readonly reason: string;
      readonly notBeforeMs?: UnixMs | null;
    },
  ): Promise<string> {
    const id = this.nextId();
    await this.pool.query(
      INSERT,
      this.params(id, entry, outcome.status, outcome.reason, outcome.notBeforeMs ?? null, null),
    );
    return id;
  }

  async markSent(id: string, providerMessageId: string | null, nowMs: UnixMs): Promise<void> {
    await this.pool.query(
      `UPDATE message_log SET status = 'sent', provider_message_id = $2, sent_at_ms = $3,
              updated_at_ms = $3
        WHERE id = $1 AND status = 'pending'`,
      [id, providerMessageId, nowMs],
    );
  }

  async markFailed(id: string, error: string, nowMs: UnixMs): Promise<void> {
    await this.pool.query(
      `UPDATE message_log SET status = 'failed', reason = 'provider_error', error = $2,
              updated_at_ms = $3
        WHERE id = $1 AND status = 'pending'`,
      [id, error.slice(0, MAX_ERROR_LENGTH), nowMs],
    );
  }

  /**
   * The provider's word on a message it accepted earlier: it reached the recipient, or it
   * did not. Returns false when no sent message has this provider id.
   */
  async recordDeliveryReport(report: {
    readonly channel: string;
    readonly providerMessageId: string;
    readonly delivered: boolean;
    readonly error?: string | null;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    const res = report.delivered
      ? await this.pool.query(
          `UPDATE message_log SET status = 'delivered', delivered_at_ms = $3, updated_at_ms = $3
            WHERE channel = $1 AND provider_message_id = $2 AND status = 'sent'`,
          [report.channel, report.providerMessageId, report.nowMs],
        )
      : await this.pool.query(
          `UPDATE message_log SET status = 'failed', reason = 'not_delivered', error = $4,
                  updated_at_ms = $3
            WHERE channel = $1 AND provider_message_id = $2 AND status = 'sent'`,
          [
            report.channel,
            report.providerMessageId,
            report.nowMs,
            report.error?.slice(0, MAX_ERROR_LENGTH) ?? null,
          ],
        );
    return (res.rowCount ?? 0) > 0;
  }

  async findById(id: string): Promise<MessageLogRow | null> {
    const res = await this.pool.query<MessageSqlRow>(
      `SELECT ${COLUMNS} FROM message_log WHERE id = $1`,
      [id],
    );
    return res.rows[0] ? toRow(res.rows[0]) : null;
  }

  /** Latest messages of one recipient, newest first (support desk and tests). */
  async listForRecipient(recipientKey: string, limit = 50): Promise<MessageLogRow[]> {
    const res = await this.pool.query<MessageSqlRow>(
      `SELECT ${COLUMNS} FROM message_log WHERE recipient_key = $1
        ORDER BY created_at_ms DESC, id DESC LIMIT $2`,
      [recipientKey, Math.min(Math.max(limit, 1), 500)],
    );
    return res.rows.map(toRow);
  }

  async purgeOlderThan(beforeMs: UnixMs): Promise<number> {
    const res = await this.pool.query('DELETE FROM message_log WHERE created_at_ms < $1', [
      beforeMs,
    ]);
    return res.rowCount ?? 0;
  }
}
