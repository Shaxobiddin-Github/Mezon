import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export type DeliveryOrderStatus =
  | 'new'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'on_the_way'
  | 'delivered'
  | 'returned'
  | 'closed'
  | 'cancelled';
export type DeliveryOrderSource = 'customer' | 'operator' | 'cashier';
export type DeliveryActorKind =
  'customer' | 'merchant' | 'courier' | 'operator' | 'dispatcher' | 'system';
export type DeliveryPaymentMethod = 'cash' | 'payme' | 'click';
export type DeliveryCourierKind = 'platform' | 'own';

export interface DeliveryOrderRow {
  readonly id: string;
  readonly organizationId: string;
  readonly storeId: string;
  readonly regionId: string | null;
  readonly kind: string;
  readonly source: DeliveryOrderSource;
  readonly status: DeliveryOrderStatus;
  readonly statusChangedAtMs: bigint;
  readonly deadlineAtMs: bigint | null;
  readonly shopOrderId: string | null;
  readonly customerAccountId: string | null;
  readonly customerName: string | null;
  readonly customerPhone: string;
  readonly pickupLat: number | null;
  readonly pickupLon: number | null;
  readonly dropAddress: string | null;
  readonly dropLandmark: string | null;
  readonly dropLat: number | null;
  readonly dropLon: number | null;
  readonly goodsTotalTiyin: bigint;
  readonly deliveryFeeTiyin: bigint;
  readonly customerDeliveryFeeTiyin: bigint;
  readonly distanceM: number | null;
  readonly weightG: number | null;
  readonly paymentMethod: DeliveryPaymentMethod;
  readonly courierAccountId: string | null;
  readonly courierKind: DeliveryCourierKind | null;
  readonly prepMinutes: number | null;
  readonly cancelReason: string | null;
  readonly createdAtMs: bigint;
  readonly updatedAtMs: bigint;
}

export interface DeliveryTransitionRow {
  readonly id: string;
  readonly orderId: string;
  readonly fromStatus: DeliveryOrderStatus | null;
  readonly toStatus: DeliveryOrderStatus;
  readonly actorKind: DeliveryActorKind;
  readonly actorId: string | null;
  readonly reason: string | null;
  readonly note: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly occurredAtMs: bigint;
  readonly createdAtMs: bigint;
}

export interface DeliveryTransitionEntry {
  readonly actorKind: DeliveryActorKind;
  readonly actorId: string | null;
  readonly reason: string | null;
  readonly note: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly occurredAtMs: UnixMs;
}

export interface CreateDeliveryOrderParams {
  readonly organizationId: UuidV7;
  readonly storeId: UuidV7;
  readonly regionId: string | null;
  readonly kind: string;
  readonly source: DeliveryOrderSource;
  readonly deadlineAtMs: UnixMs | null;
  readonly shopOrderId: string | null;
  readonly customerAccountId: string | null;
  readonly customerName: string | null;
  readonly customerPhone: string;
  readonly pickupLat: number | null;
  readonly pickupLon: number | null;
  readonly dropAddress: string | null;
  readonly dropLandmark: string | null;
  readonly dropLat: number | null;
  readonly dropLon: number | null;
  readonly goodsTotalTiyin: bigint;
  readonly deliveryFeeTiyin: bigint;
  readonly customerDeliveryFeeTiyin: bigint;
  readonly distanceM: number | null;
  readonly weightG: number | null;
  readonly paymentMethod: DeliveryPaymentMethod;
  readonly entry: DeliveryTransitionEntry;
  readonly nowMs: UnixMs;
}

/** What a transition changes besides the status. `undefined` keeps the stored value. */
export interface DeliveryOrderPatch {
  readonly deadlineAtMs: UnixMs | null;
  readonly prepMinutes?: number;
  readonly courierAccountId?: string | null;
  readonly courierKind?: DeliveryCourierKind | null;
  readonly cancelReason?: string;
}

export type DeliveryMoveDecision =
  | { readonly ok: true; readonly to: DeliveryOrderStatus; readonly patch: DeliveryOrderPatch }
  | { readonly ok: false; readonly code: string };

export type DeliveryMoveResult =
  | { readonly ok: true; readonly order: DeliveryOrderRow }
  | { readonly ok: false; readonly code: string; readonly order: DeliveryOrderRow | null };

interface OrderSqlRow {
  id: string;
  organization_id: string;
  store_id: string;
  region_id: string | null;
  kind: string;
  source: DeliveryOrderSource;
  status: DeliveryOrderStatus;
  status_changed_at_ms: string;
  deadline_at_ms: string | null;
  shop_order_id: string | null;
  customer_account_id: string | null;
  customer_name: string | null;
  customer_phone: string;
  pickup_lat: number | null;
  pickup_lon: number | null;
  drop_address: string | null;
  drop_landmark: string | null;
  drop_lat: number | null;
  drop_lon: number | null;
  goods_total_tiyin: string;
  delivery_fee_tiyin: string;
  customer_delivery_fee_tiyin: string;
  distance_m: number | null;
  weight_g: number | null;
  payment_method: DeliveryPaymentMethod;
  courier_account_id: string | null;
  courier_kind: DeliveryCourierKind | null;
  prep_minutes: number | null;
  cancel_reason: string | null;
  created_at_ms: string;
  updated_at_ms: string;
}

function toOrder(r: OrderSqlRow): DeliveryOrderRow {
  return {
    id: r.id,
    organizationId: r.organization_id,
    storeId: r.store_id,
    regionId: r.region_id,
    kind: r.kind,
    source: r.source,
    status: r.status,
    statusChangedAtMs: BigInt(r.status_changed_at_ms),
    deadlineAtMs: r.deadline_at_ms === null ? null : BigInt(r.deadline_at_ms),
    shopOrderId: r.shop_order_id,
    customerAccountId: r.customer_account_id,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    pickupLat: r.pickup_lat,
    pickupLon: r.pickup_lon,
    dropAddress: r.drop_address,
    dropLandmark: r.drop_landmark,
    dropLat: r.drop_lat,
    dropLon: r.drop_lon,
    goodsTotalTiyin: BigInt(r.goods_total_tiyin),
    deliveryFeeTiyin: BigInt(r.delivery_fee_tiyin),
    customerDeliveryFeeTiyin: BigInt(r.customer_delivery_fee_tiyin),
    distanceM: r.distance_m,
    weightG: r.weight_g,
    paymentMethod: r.payment_method,
    courierAccountId: r.courier_account_id,
    courierKind: r.courier_kind,
    prepMinutes: r.prep_minutes,
    cancelReason: r.cancel_reason,
    createdAtMs: BigInt(r.created_at_ms),
    updatedAtMs: BigInt(r.updated_at_ms),
  };
}

/**
 * Storage of delivery orders and their journal. Everything runs under `withPgTenantContext`, so
 * one organization never reads or moves another's order (RLS).
 */
export class CloudDeliveryStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  private async log(
    client: pg.PoolClient,
    organizationId: UuidV7,
    orderId: string,
    from: DeliveryOrderStatus | null,
    to: DeliveryOrderStatus,
    entry: DeliveryTransitionEntry,
    nowMs: UnixMs,
  ): Promise<void> {
    await client.query(
      `INSERT INTO delivery_order_transitions (id, organization_id, created_at_ms, updated_at_ms,
              order_id, from_status, to_status, actor_kind, actor_id, reason, note, lat, lon,
              occurred_at_ms)
       VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        this.nextId(),
        organizationId,
        nowMs,
        orderId,
        from,
        to,
        entry.actorKind,
        entry.actorId,
        entry.reason,
        entry.note,
        entry.lat,
        entry.lon,
        entry.occurredAtMs,
      ],
    );
  }

  async createOrder(p: CreateDeliveryOrderParams): Promise<DeliveryOrderRow> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const id = this.nextId();
      const res = await client.query<OrderSqlRow>(
        `INSERT INTO delivery_orders (id, organization_id, created_at_ms, updated_at_ms,
                store_id, region_id, kind, source, status, status_changed_at_ms, deadline_at_ms,
                shop_order_id, customer_account_id, customer_name, customer_phone,
                pickup_lat, pickup_lon, drop_address, drop_landmark, drop_lat, drop_lon,
                goods_total_tiyin, delivery_fee_tiyin, customer_delivery_fee_tiyin,
                distance_m, weight_g, payment_method)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, 'new', $3, $8, $9, $10, $11, $12,
                 $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
         RETURNING *`,
        [
          id,
          p.organizationId,
          p.nowMs,
          p.storeId,
          p.regionId,
          p.kind,
          p.source,
          p.deadlineAtMs,
          p.shopOrderId,
          p.customerAccountId,
          p.customerName,
          p.customerPhone,
          p.pickupLat,
          p.pickupLon,
          p.dropAddress,
          p.dropLandmark,
          p.dropLat,
          p.dropLon,
          p.goodsTotalTiyin,
          p.deliveryFeeTiyin,
          p.customerDeliveryFeeTiyin,
          p.distanceM,
          p.weightG,
          p.paymentMethod,
        ],
      );
      const row = res.rows[0];
      if (!row) throw new Error('delivery_orders insert returned no row');
      await this.log(client, p.organizationId, id, null, 'new', p.entry, p.nowMs);
      return toOrder(row);
    });
  }

  async getOrder(organizationId: UuidV7, orderId: string): Promise<DeliveryOrderRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<OrderSqlRow>(
        'SELECT * FROM delivery_orders WHERE organization_id = $1 AND id = $2::uuid',
        [organizationId, orderId],
      );
      return res.rows[0] ? toOrder(res.rows[0]) : null;
    });
  }

  /**
   * Orders of every merchant that sit in `status` past their deadline, oldest first. Only the
   * two ids come back: the order itself is then read and moved inside its own organization.
   */
  async listPastDeadline(
    status: DeliveryOrderStatus,
    nowMs: UnixMs,
    limit: number,
  ): Promise<{ organizationId: UuidV7; orderId: string }[]> {
    const res = await this.pool.query<{ organization_id: string; order_id: string }>(
      'SELECT organization_id, order_id FROM delivery_orders_past_deadline($1, $2, $3)',
      [status, nowMs, limit],
    );
    return res.rows.map((r) => ({
      organizationId: r.organization_id as UuidV7,
      orderId: r.order_id,
    }));
  }

  /**
   * The merchant's orders, newest first. `before` is the `createdAtMs` of the last row of the
   * previous page.
   */
  async listOrders(
    organizationId: UuidV7,
    filter: {
      readonly statuses?: readonly DeliveryOrderStatus[];
      readonly storeId?: string;
      readonly beforeCreatedAtMs?: bigint;
      readonly limit: number;
    },
  ): Promise<DeliveryOrderRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<OrderSqlRow>(
        `SELECT * FROM delivery_orders
          WHERE organization_id = $1
            AND ($2::text[] IS NULL OR status = ANY($2::text[]))
            AND ($3::uuid IS NULL OR store_id = $3::uuid)
            AND ($4::bigint IS NULL OR created_at_ms < $4::bigint)
          ORDER BY created_at_ms DESC, id DESC
          LIMIT $5`,
        [
          organizationId,
          filter.statuses && filter.statuses.length > 0 ? [...filter.statuses] : null,
          filter.storeId ?? null,
          filter.beforeCreatedAtMs ?? null,
          Math.max(1, Math.min(200, filter.limit)),
        ],
      );
      return res.rows.map(toOrder);
    });
  }

  /**
   * Moves an order to another status. The row is locked first and `decide` sees the locked
   * state, so two requests that arrive together cannot both pass: the second one decides on
   * what the first one left. The status change and its journal row commit together.
   */
  async moveOrder(params: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly entry: DeliveryTransitionEntry;
    readonly nowMs: UnixMs;
    readonly decide: (order: DeliveryOrderRow) => DeliveryMoveDecision;
  }): Promise<DeliveryMoveResult> {
    const { organizationId, orderId, nowMs } = params;
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const found = await client.query<OrderSqlRow>(
        'SELECT * FROM delivery_orders WHERE organization_id = $1 AND id = $2::uuid FOR UPDATE',
        [organizationId, orderId],
      );
      if (!found.rows[0]) return { ok: false, code: 'ORDER_NOT_FOUND', order: null };
      const before = toOrder(found.rows[0]);
      const decision = params.decide(before);
      if (!decision.ok) return { ok: false, code: decision.code, order: before };
      const { patch } = decision;
      const updated = await client.query<OrderSqlRow>(
        `UPDATE delivery_orders
            SET status = $3, status_changed_at_ms = $4, updated_at_ms = $4, deadline_at_ms = $5,
                prep_minutes = COALESCE($6::integer, prep_minutes),
                courier_account_id = CASE WHEN $7::boolean THEN $8::uuid ELSE courier_account_id END,
                courier_kind = CASE WHEN $9::boolean THEN $10::text ELSE courier_kind END,
                cancel_reason = COALESCE($11::text, cancel_reason)
          WHERE organization_id = $1 AND id = $2::uuid
          RETURNING *`,
        [
          organizationId,
          orderId,
          decision.to,
          nowMs,
          patch.deadlineAtMs,
          patch.prepMinutes ?? null,
          patch.courierAccountId !== undefined,
          patch.courierAccountId ?? null,
          patch.courierKind !== undefined,
          patch.courierKind ?? null,
          patch.cancelReason ?? null,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new Error('delivery_orders update returned no row');
      await this.log(
        client,
        organizationId,
        orderId,
        before.status,
        decision.to,
        params.entry,
        nowMs,
      );
      return { ok: true, order: toOrder(row) };
    });
  }

  async listTransitions(organizationId: UuidV7, orderId: string): Promise<DeliveryTransitionRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        order_id: string;
        from_status: DeliveryOrderStatus | null;
        to_status: DeliveryOrderStatus;
        actor_kind: DeliveryActorKind;
        actor_id: string | null;
        reason: string | null;
        note: string | null;
        lat: number | null;
        lon: number | null;
        occurred_at_ms: string;
        created_at_ms: string;
      }>(
        `SELECT id, order_id, from_status, to_status, actor_kind, actor_id, reason, note, lat, lon,
                occurred_at_ms, created_at_ms
           FROM delivery_order_transitions
          WHERE organization_id = $1 AND order_id = $2::uuid
          ORDER BY created_at_ms, id`,
        [organizationId, orderId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        orderId: r.order_id,
        fromStatus: r.from_status,
        toStatus: r.to_status,
        actorKind: r.actor_kind,
        actorId: r.actor_id,
        reason: r.reason,
        note: r.note,
        lat: r.lat,
        lon: r.lon,
        occurredAtMs: BigInt(r.occurred_at_ms),
        createdAtMs: BigInt(r.created_at_ms),
      }));
    });
  }
}
