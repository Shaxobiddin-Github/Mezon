import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export type PaymentProviderKey = 'payme' | 'click';
export type PaymentEnvironmentKey = 'sandbox' | 'live';
/** 1 created, 2 paid, -1 cancelled before payment, -2 cancelled after payment. */
export type PaymentState = 1 | 2 | -1 | -2;

export interface PaymentTransactionRow {
  readonly id: string;
  /** A short whole number naming the same transaction. */
  readonly seqNo: number;
  readonly provider: PaymentProviderKey;
  readonly environment: PaymentEnvironmentKey;
  readonly providerTransactionId: string;
  readonly orderId: string;
  readonly amountTiyin: bigint;
  readonly state: PaymentState;
  readonly reason: number | null;
  readonly providerTimeMs: bigint;
  readonly createdAtMs: bigint;
  readonly performedAtMs: bigint | null;
  readonly cancelledAtMs: bigint | null;
}

/** The order facts a payment needs, read inside the same transaction. */
export interface PayableOrderRow {
  readonly id: string;
  readonly status: string;
  readonly paymentMethod: string;
  /** Goods plus what the customer pays for delivery. */
  readonly payableTiyin: bigint;
}

interface TxSqlRow {
  id: string;
  seq_no: number;
  provider: PaymentProviderKey;
  environment: PaymentEnvironmentKey;
  provider_transaction_id: string;
  order_id: string;
  amount_tiyin: string;
  state: number;
  reason: number | null;
  provider_time_ms: string;
  created_at_ms: string;
  performed_at_ms: string | null;
  cancelled_at_ms: string | null;
}

const toRow = (r: TxSqlRow): PaymentTransactionRow => ({
  id: r.id,
  seqNo: r.seq_no,
  provider: r.provider,
  environment: r.environment,
  providerTransactionId: r.provider_transaction_id,
  orderId: r.order_id,
  amountTiyin: BigInt(r.amount_tiyin),
  state: r.state as PaymentState,
  reason: r.reason,
  providerTimeMs: BigInt(r.provider_time_ms),
  createdAtMs: BigInt(r.created_at_ms),
  performedAtMs: r.performed_at_ms === null ? null : BigInt(r.performed_at_ms),
  cancelledAtMs: r.cancelled_at_ms === null ? null : BigInt(r.cancelled_at_ms),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a provider handler may do inside one transaction of one merchant. */
export interface PaymentTx {
  /** Locks the transaction row, so two calls about the same payment run one after the other. */
  findByProviderId(providerTransactionId: string): Promise<PaymentTransactionRow | null>;
  /** Finds by the short number and locks the row. */
  findBySeqNo(seqNo: number): Promise<PaymentTransactionRow | null>;
  /** The transaction that is waiting or paid for this order, if any. */
  findLiveForOrder(orderId: string): Promise<PaymentTransactionRow | null>;
  /** Locks the order row; null when the id is not an order of this merchant. */
  findOrder(orderId: string): Promise<PayableOrderRow | null>;
  /** Returns null when another live transaction for the order got in first. */
  insert(p: {
    readonly providerTransactionId: string;
    readonly orderId: string;
    readonly amountTiyin: bigint;
    readonly providerTimeMs: UnixMs;
  }): Promise<PaymentTransactionRow | null>;
  markPerformed(id: string): Promise<PaymentTransactionRow>;
  markCancelled(id: string, state: -1 | -2, reason: number): Promise<PaymentTransactionRow>;
}

/**
 * Storage of provider payment transactions. Every call runs in the merchant's tenant context,
 * so a callback addressed to one merchant can never read or change another merchant's payment.
 */
export class CloudPaymentStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async transact<T>(
    scope: {
      readonly organizationId: UuidV7;
      readonly provider: PaymentProviderKey;
      readonly environment: PaymentEnvironmentKey;
      readonly nowMs: UnixMs;
    },
    fn: (tx: PaymentTx) => Promise<T>,
  ): Promise<T> {
    const { organizationId, provider, environment, nowMs } = scope;
    return withPgTenantContext(this.pool, organizationId, async (_db, client) => {
      const one = async (text: string, values: unknown[]) => {
        const res = await client.query<TxSqlRow>(text, values);
        return res.rows[0] ? toRow(res.rows[0]) : null;
      };
      const must = async (text: string, values: unknown[]) => {
        const row = await one(text, values);
        if (!row) throw new Error('payment_transactions update returned no row');
        return row;
      };
      return fn({
        findByProviderId: (providerTransactionId) =>
          one(
            `SELECT * FROM payment_transactions
              WHERE organization_id = $1 AND provider = $2 AND environment = $3
                AND provider_transaction_id = $4 FOR UPDATE`,
            [organizationId, provider, environment, providerTransactionId],
          ),
        findBySeqNo: (seqNo) =>
          Number.isSafeInteger(seqNo) && seqNo > 0 && seqNo <= 2_147_483_647
            ? one(
                `SELECT * FROM payment_transactions
                  WHERE organization_id = $1 AND provider = $2 AND environment = $3
                    AND seq_no = $4 FOR UPDATE`,
                [organizationId, provider, environment, seqNo],
              )
            : Promise.resolve(null),
        findLiveForOrder: (orderId) =>
          UUID.test(orderId)
            ? one(
                `SELECT * FROM payment_transactions
                  WHERE organization_id = $1 AND order_id = $2::uuid AND state IN (1, 2)`,
                [organizationId, orderId],
              )
            : Promise.resolve(null),
        findOrder: async (orderId) => {
          if (!UUID.test(orderId)) return null;
          const res = await client.query<{
            id: string;
            status: string;
            payment_method: string;
            payable: string;
          }>(
            `SELECT id, status, payment_method,
                    goods_total_tiyin + customer_delivery_fee_tiyin AS payable
               FROM delivery_orders WHERE organization_id = $1 AND id = $2::uuid FOR UPDATE`,
            [organizationId, orderId],
          );
          const r = res.rows[0];
          return r
            ? {
                id: r.id,
                status: r.status,
                paymentMethod: r.payment_method,
                payableTiyin: BigInt(r.payable),
              }
            : null;
        },
        insert: (p) =>
          one(
            `INSERT INTO payment_transactions (id, organization_id, created_at_ms, updated_at_ms,
                    provider, environment, provider_transaction_id, order_id, amount_tiyin, state,
                    provider_time_ms)
             VALUES ($1, $2, $3, $3, $4, $5, $6, $7::uuid, $8, 1, $9)
             ON CONFLICT DO NOTHING RETURNING *`,
            [
              this.nextId(),
              organizationId,
              nowMs,
              provider,
              environment,
              p.providerTransactionId,
              p.orderId,
              p.amountTiyin,
              p.providerTimeMs,
            ],
          ),
        markPerformed: (id) =>
          must(
            `UPDATE payment_transactions SET state = 2, performed_at_ms = $3, updated_at_ms = $3
              WHERE organization_id = $1 AND id = $2 RETURNING *`,
            [organizationId, id, nowMs],
          ),
        markCancelled: (id, state, reason) =>
          must(
            `UPDATE payment_transactions
                SET state = $3, reason = $4, cancelled_at_ms = $5, updated_at_ms = $5
              WHERE organization_id = $1 AND id = $2 RETURNING *`,
            [organizationId, id, state, reason, nowMs],
          ),
      });
    });
  }

  /** Transactions the provider created in a period, oldest first (reconciliation). */
  async listByProviderTime(p: {
    readonly organizationId: UuidV7;
    readonly provider: PaymentProviderKey;
    readonly environment: PaymentEnvironmentKey;
    readonly fromMs: bigint;
    readonly toMs: bigint;
  }): Promise<PaymentTransactionRow[]> {
    return withPgTenantContext(this.pool, p.organizationId, async (_db, client) => {
      const res = await client.query<TxSqlRow>(
        `SELECT * FROM payment_transactions
          WHERE organization_id = $1 AND provider = $2 AND environment = $3
            AND provider_time_ms >= $4 AND provider_time_ms <= $5
          ORDER BY provider_time_ms, id`,
        [p.organizationId, p.provider, p.environment, p.fromMs, p.toMs],
      );
      return res.rows.map(toRow);
    });
  }

  /** Whether an order has been paid online. */
  async isOrderPaid(organizationId: UuidV7, orderId: string): Promise<boolean> {
    return withPgTenantContext(this.pool, organizationId, async (_db, client) => {
      const res = await client.query(
        'SELECT 1 FROM payment_transactions WHERE organization_id = $1 AND order_id = $2::uuid AND state = 2',
        [organizationId, orderId],
      );
      return res.rows.length > 0;
    });
  }
}
