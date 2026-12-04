import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';

export type FiscalReceiptKind = 'sale' | 'refund';
export type FiscalQueueState = 'pending' | 'done' | 'failed';
export type FiscalEnvironmentKey = 'sandbox' | 'live';

export interface FiscalQueueRow {
  readonly id: string;
  readonly organizationId: string;
  readonly kind: FiscalReceiptKind;
  readonly orderId: string;
  readonly paymentTransactionId: string | null;
  readonly originalReceiptId: string | null;
  readonly idempotencyKey: string;
  readonly provider: string;
  readonly environment: FiscalEnvironmentKey;
  readonly payloadJson: string;
  readonly state: FiscalQueueState;
  readonly attempts: number;
  readonly nextAttemptAtMs: bigint;
  readonly lastErrorCode: string | null;
  readonly lastErrorMessage: string | null;
  readonly resultJson: string | null;
  readonly createdAtMs: bigint;
  readonly doneAtMs: bigint | null;
}

export interface FiscalQueueCounts {
  readonly pending: number;
  readonly failed: number;
  readonly done: number;
  /** When the oldest receipt still waiting was queued. */
  readonly oldestPendingAtMs: bigint | null;
}

interface SqlRow {
  id: string;
  organization_id: string;
  kind: FiscalReceiptKind;
  order_id: string;
  payment_transaction_id: string | null;
  original_receipt_id: string | null;
  idempotency_key: string;
  provider: string;
  environment: FiscalEnvironmentKey;
  payload_json: string;
  state: FiscalQueueState;
  attempts: number;
  next_attempt_at_ms: string;
  last_error_code: string | null;
  last_error_message: string | null;
  result_json: string | null;
  created_at_ms: string;
  done_at_ms: string | null;
}

const toRow = (r: SqlRow): FiscalQueueRow => ({
  id: r.id,
  organizationId: r.organization_id,
  kind: r.kind,
  orderId: r.order_id,
  paymentTransactionId: r.payment_transaction_id,
  originalReceiptId: r.original_receipt_id,
  idempotencyKey: r.idempotency_key,
  provider: r.provider,
  environment: r.environment,
  payloadJson: r.payload_json,
  state: r.state,
  attempts: r.attempts,
  nextAttemptAtMs: BigInt(r.next_attempt_at_ms),
  lastErrorCode: r.last_error_code,
  lastErrorMessage: r.last_error_message,
  resultJson: r.result_json,
  createdAtMs: BigInt(r.created_at_ms),
  doneAtMs: r.done_at_ms === null ? null : BigInt(r.done_at_ms),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_MESSAGE_MAX = 1000;

/**
 * The queue of receipts for the fiscal register. A worker claims due rows of all merchants with
 * a lease, so two workers never send the same receipt at once and a crashed worker's rows come
 * back by themselves. Reads for a merchant always name the merchant.
 */
export class CloudFiscalQueueStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  /**
   * Queues a receipt once per `idempotencyKey` of the merchant. `created` is false when the
   * same event was queued before; the earlier row is returned untouched.
   */
  async enqueue(p: {
    readonly organizationId: string;
    readonly kind: FiscalReceiptKind;
    readonly orderId: string;
    readonly paymentTransactionId?: string | null;
    readonly originalReceiptId?: string | null;
    readonly idempotencyKey: string;
    readonly provider: string;
    readonly environment: FiscalEnvironmentKey;
    readonly payloadJson: string;
    readonly nowMs: UnixMs;
  }): Promise<{ row: FiscalQueueRow; created: boolean }> {
    const inserted = await this.pool.query<SqlRow>(
      `INSERT INTO fiscal_receipt_queue (id, created_at_ms, updated_at_ms, organization_id, kind,
              order_id, payment_transaction_id, original_receipt_id, idempotency_key, provider,
              environment, payload_json, next_attempt_at_ms)
       VALUES ($1, $2, $2, $3::uuid, $4, $5::uuid, $6::uuid, $7::uuid, $8, $9, $10, $11, $2)
       ON CONFLICT (organization_id, idempotency_key) DO NOTHING RETURNING *`,
      [
        this.nextId(),
        p.nowMs,
        p.organizationId,
        p.kind,
        p.orderId,
        p.paymentTransactionId ?? null,
        p.originalReceiptId ?? null,
        p.idempotencyKey,
        p.provider,
        p.environment,
        p.payloadJson,
      ],
    );
    if (inserted.rows[0]) return { row: toRow(inserted.rows[0]), created: true };
    const existing = await this.pool.query<SqlRow>(
      `SELECT * FROM fiscal_receipt_queue
        WHERE organization_id = $1::uuid AND idempotency_key = $2`,
      [p.organizationId, p.idempotencyKey],
    );
    if (!existing.rows[0]) throw new Error('fiscal_receipt_queue: conflicting row disappeared');
    return { row: toRow(existing.rows[0]), created: false };
  }

  /**
   * Takes up to `limit` due receipts for this worker and counts the attempt. A row stays taken
   * until `leaseMs` passes or the worker records the outcome.
   */
  async claimDue(nowMs: UnixMs, limit: number, leaseMs: number): Promise<FiscalQueueRow[]> {
    const res = await this.pool.query<SqlRow>(
      `UPDATE fiscal_receipt_queue q
          SET lease_until_ms = $1::bigint + $3::bigint, attempts = q.attempts + 1,
              updated_at_ms = $1
        WHERE q.id IN (
                SELECT id FROM fiscal_receipt_queue
                 WHERE state = 'pending' AND next_attempt_at_ms <= $1
                   AND (lease_until_ms IS NULL OR lease_until_ms <= $1)
                 ORDER BY next_attempt_at_ms, id
                 LIMIT $2
                   FOR UPDATE SKIP LOCKED)
        RETURNING q.*`,
      [nowMs, limit, leaseMs],
    );
    return res.rows.map(toRow).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  async markDone(id: string, resultJson: string, nowMs: UnixMs): Promise<void> {
    await this.pool.query(
      `UPDATE fiscal_receipt_queue
          SET state = 'done', result_json = $2, done_at_ms = $3, updated_at_ms = $3,
              lease_until_ms = NULL, last_error_code = NULL, last_error_message = NULL
        WHERE id = $1::uuid AND state = 'pending'`,
      [id, resultJson, nowMs],
    );
  }

  /** Leaves the receipt in the queue for another try at `nextAttemptAtMs`. */
  async markRetry(p: {
    readonly id: string;
    readonly nextAttemptAtMs: UnixMs | bigint;
    readonly code: string;
    readonly message: string;
    readonly nowMs: UnixMs;
    /** False gives the attempt back: the register was not asked (e.g. a refund waits for its sale). */
    readonly countAttempt?: boolean;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE fiscal_receipt_queue
          SET next_attempt_at_ms = $2, last_error_code = $3, last_error_message = $4,
              updated_at_ms = $5, lease_until_ms = NULL,
              attempts = CASE WHEN $6::boolean THEN attempts ELSE GREATEST(attempts - 1, 0) END
        WHERE id = $1::uuid AND state = 'pending'`,
      [
        p.id,
        p.nextAttemptAtMs,
        p.code,
        p.message.slice(0, ERROR_MESSAGE_MAX),
        p.nowMs,
        p.countAttempt ?? true,
      ],
    );
  }

  /** Stops trying. The row stays for a person to look at and, if needed, to put back. */
  async markFailed(id: string, code: string, message: string, nowMs: UnixMs): Promise<void> {
    await this.pool.query(
      `UPDATE fiscal_receipt_queue
          SET state = 'failed', last_error_code = $2, last_error_message = $3,
              updated_at_ms = $4, lease_until_ms = NULL
        WHERE id = $1::uuid AND state = 'pending'`,
      [id, code, message.slice(0, ERROR_MESSAGE_MAX), nowMs],
    );
  }

  /** Puts a failed receipt of this merchant back in the queue with a fresh count of attempts. */
  async requeueFailed(organizationId: string, id: string, nowMs: UnixMs): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const res = await this.pool.query(
      `UPDATE fiscal_receipt_queue
          SET state = 'pending', attempts = 0, next_attempt_at_ms = $3, updated_at_ms = $3
        WHERE organization_id = $1::uuid AND id = $2::uuid AND state = 'failed'`,
      [organizationId, id, nowMs],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async get(organizationId: string, id: string): Promise<FiscalQueueRow | null> {
    if (!UUID.test(id)) return null;
    const res = await this.pool.query<SqlRow>(
      'SELECT * FROM fiscal_receipt_queue WHERE organization_id = $1::uuid AND id = $2::uuid',
      [organizationId, id],
    );
    return res.rows[0] ? toRow(res.rows[0]) : null;
  }

  /** Receipts of one order, oldest first. */
  async listForOrder(organizationId: string, orderId: string): Promise<FiscalQueueRow[]> {
    if (!UUID.test(orderId)) return [];
    const res = await this.pool.query<SqlRow>(
      `SELECT * FROM fiscal_receipt_queue
        WHERE organization_id = $1::uuid AND order_id = $2::uuid ORDER BY created_at_ms, id`,
      [organizationId, orderId],
    );
    return res.rows.map(toRow);
  }

  async counts(organizationId: string): Promise<FiscalQueueCounts> {
    const res = await this.pool.query<{ state: FiscalQueueState; n: string; oldest: string }>(
      `SELECT state, count(*) AS n, min(created_at_ms) AS oldest FROM fiscal_receipt_queue
        WHERE organization_id = $1::uuid GROUP BY state`,
      [organizationId],
    );
    const of = (state: FiscalQueueState) => res.rows.find((r) => r.state === state);
    const pending = of('pending');
    return {
      pending: Number(pending?.n ?? 0),
      failed: Number(of('failed')?.n ?? 0),
      done: Number(of('done')?.n ?? 0),
      oldestPendingAtMs: pending ? BigInt(pending.oldest) : null,
    };
  }
}
