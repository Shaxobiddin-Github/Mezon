import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';
import type { DeliveryOrderStatus } from './delivery-store.js';

export interface AntifraudFlagRow {
  readonly id: string;
  readonly organizationId: string;
  readonly orderId: string;
  readonly rule: string;
  readonly orderStatus: DeliveryOrderStatus;
  readonly customerPhone: string;
  readonly customerAccountId: string | null;
  readonly observed: bigint;
  readonly threshold: bigint;
  readonly createdAtMs: bigint;
}

/** What earlier orders of one phone say, within one organization. */
export interface AntifraudPhoneHistory {
  readonly doorRefusals: number;
  readonly cancellations: number;
  readonly ordersPlaced: number;
  readonly deliveredBefore: number;
}

interface FlagSqlRow {
  id: string;
  organization_id: string;
  order_id: string;
  rule: string;
  order_status: DeliveryOrderStatus;
  customer_phone: string;
  customer_account_id: string | null;
  observed: string;
  threshold: string;
  created_at_ms: string;
}

function toFlag(r: FlagSqlRow): AntifraudFlagRow {
  return {
    id: r.id,
    organizationId: r.organization_id,
    orderId: r.order_id,
    rule: r.rule,
    orderStatus: r.order_status,
    customerPhone: r.customer_phone,
    customerAccountId: r.customer_account_id,
    observed: BigInt(r.observed),
    threshold: BigInt(r.threshold),
    createdAtMs: BigInt(r.created_at_ms),
  };
}

/**
 * Facts for the anti-fraud rules and the journal of flags. Everything runs under
 * `withPgTenantContext`: a merchant's flags are counted from, and shown to, that merchant only.
 */
export class CloudAntifraudStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  /** Counts over the orders of one phone. The order being checked is itself counted, except in `deliveredBefore`. */
  async phoneHistory(p: {
    readonly organizationId: UuidV7;
    readonly customerPhone: string;
    readonly orderId: string;
    readonly refusalsSinceMs: bigint;
    readonly cancellationsSinceMs: bigint;
    readonly cancellationReasons: readonly string[];
    readonly ordersSinceMs: bigint;
  }): Promise<AntifraudPhoneHistory> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const res = await client.query<{
        door_refusals: string;
        cancellations: string;
        orders_placed: string;
        delivered_before: string;
      }>(
        `WITH mine AS (
           SELECT id, status, cancel_reason, status_changed_at_ms, created_at_ms
             FROM delivery_orders
            WHERE organization_id = $1 AND customer_phone = $2
         )
         SELECT
           (SELECT count(DISTINCT t.order_id)
              FROM delivery_order_transitions t JOIN mine ON mine.id = t.order_id
             WHERE t.organization_id = $1 AND t.to_status = 'returned'
               AND t.created_at_ms >= $4::bigint) AS door_refusals,
           (SELECT count(*) FROM mine
             WHERE status = 'cancelled' AND cancel_reason = ANY($6::text[])
               AND status_changed_at_ms >= $5::bigint) AS cancellations,
           (SELECT count(*) FROM mine WHERE created_at_ms >= $7::bigint) AS orders_placed,
           (SELECT count(DISTINCT t.order_id)
              FROM delivery_order_transitions t JOIN mine ON mine.id = t.order_id
             WHERE t.organization_id = $1 AND t.to_status = 'delivered'
               AND t.order_id <> $3::uuid) AS delivered_before`,
        [
          p.organizationId,
          p.customerPhone,
          p.orderId,
          p.refusalsSinceMs,
          p.cancellationsSinceMs,
          [...p.cancellationReasons],
          p.ordersSinceMs,
        ],
      );
      const row = res.rows[0];
      return {
        doorRefusals: Number(row?.door_refusals ?? 0),
        cancellations: Number(row?.cancellations ?? 0),
        ordersPlaced: Number(row?.orders_placed ?? 0),
        deliveredBefore: Number(row?.delivered_before ?? 0),
      };
    });
  }

  /** Writes a flag. Returns false when this order already carries a flag of this rule. */
  async addFlag(p: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly rule: string;
    readonly orderStatus: DeliveryOrderStatus;
    readonly customerPhone: string;
    readonly customerAccountId: string | null;
    readonly observed: bigint;
    readonly threshold: bigint;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const res = await client.query(
        `INSERT INTO antifraud_flags (id, organization_id, created_at_ms, updated_at_ms,
                order_id, rule, order_status, customer_phone, customer_account_id,
                observed, threshold)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (organization_id, order_id, rule) DO NOTHING`,
        [
          this.nextId(),
          p.organizationId,
          p.nowMs,
          p.orderId,
          p.rule,
          p.orderStatus,
          p.customerPhone,
          p.customerAccountId,
          p.observed,
          p.threshold,
        ],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  /** Flags, newest first. `beforeCreatedAtMs` is the `createdAtMs` of the previous page's last row. */
  async listFlags(
    organizationId: UuidV7,
    filter: {
      readonly orderId?: string;
      readonly customerPhone?: string;
      readonly rule?: string;
      readonly beforeCreatedAtMs?: bigint;
      readonly limit: number;
    },
  ): Promise<AntifraudFlagRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<FlagSqlRow>(
        `SELECT * FROM antifraud_flags
          WHERE organization_id = $1
            AND ($2::uuid IS NULL OR order_id = $2::uuid)
            AND ($3::text IS NULL OR customer_phone = $3::text)
            AND ($4::text IS NULL OR rule = $4::text)
            AND ($5::bigint IS NULL OR created_at_ms < $5::bigint)
          ORDER BY created_at_ms DESC, id DESC
          LIMIT $6`,
        [
          organizationId,
          filter.orderId ?? null,
          filter.customerPhone ?? null,
          filter.rule ?? null,
          filter.beforeCreatedAtMs ?? null,
          Math.max(1, Math.min(200, filter.limit)),
        ],
      );
      return res.rows.map(toFlag);
    });
  }
}
