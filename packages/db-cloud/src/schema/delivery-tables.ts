import { sql } from 'drizzle-orm';
import { check, doublePrecision, index, integer, text } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

const STATUSES = sql.raw(
  `('new', 'accepted', 'preparing', 'ready', 'on_the_way', 'delivered', 'returned', 'closed', 'cancelled')`,
);

/**
 * The order core of the delivery platform (specification section 3): pick-up point, drop-off
 * point, load, price, performer and status. One row per order of any kind; a kind only adds
 * rules, never a new table. Belongs to the merchant's organization (RLS).
 */
export const deliveryOrders = cloudSchemaRegistry.defineTable(
  { name: 'delivery_orders', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    /** The branch the order is picked up from (a `cloud_stores` row). */
    storeId: pgUuidV7('store_id').notNull(),
    regionId: pgUuidV7('region_id'),
    /** Order kind key (`goods`, `prepared_food`, ...): a setting-driven list, not an enum. */
    kind: text('kind').notNull().default('goods'),
    /** Who entered the order. */
    source: text('source').notNull(),
    status: text('status').notNull().default('new'),
    statusChangedAtMs: pgBigint('status_changed_at_ms').notNull(),
    /** When the current status runs past its limit; null when it has none. */
    deadlineAtMs: pgBigint('deadline_at_ms'),
    /** Link to the online shop order, when the order came from the shop site. */
    shopOrderId: pgUuidV7('shop_order_id'),
    customerAccountId: pgUuidV7('customer_account_id'),
    customerName: text('customer_name'),
    customerPhone: text('customer_phone').notNull(),
    pickupLat: doublePrecision('pickup_lat'),
    pickupLon: doublePrecision('pickup_lon'),
    dropAddress: text('drop_address'),
    /** Free-text landmark: house numbers are unreliable in small towns. */
    dropLandmark: text('drop_landmark'),
    dropLat: doublePrecision('drop_lat'),
    dropLon: doublePrecision('drop_lon'),
    /** Price is frozen when the order is placed; a later change of the fee table does not touch it. */
    goodsTotalTiyin: pgBigint('goods_total_tiyin').notNull(),
    deliveryFeeTiyin: pgBigint('delivery_fee_tiyin').notNull(),
    /** What the customer pays for delivery; 0 when the merchant pays. */
    customerDeliveryFeeTiyin: pgBigint('customer_delivery_fee_tiyin').notNull(),
    distanceM: integer('distance_m'),
    weightG: integer('weight_g'),
    paymentMethod: text('payment_method').notNull().default('cash'),
    courierAccountId: pgUuidV7('courier_account_id'),
    /** `platform` driver or the merchant's `own` courier. */
    courierKind: text('courier_kind'),
    /** Preparation time the merchant chose, minutes. */
    prepMinutes: integer('prep_minutes'),
    cancelReason: text('cancel_reason'),
  }),
  (self) => [
    index('idx_delivery_orders_org_status').on(self.organizationId, self.status, self.createdAtMs),
    index('idx_delivery_orders_store_time').on(self.organizationId, self.storeId, self.createdAtMs),
    index('idx_delivery_orders_courier').on(self.courierAccountId, self.status),
    index('idx_delivery_orders_deadline').on(self.deadlineAtMs),
    // Anti-fraud counts earlier orders of one phone.
    index('idx_delivery_orders_phone').on(
      self.organizationId,
      self.customerPhone,
      self.createdAtMs,
    ),
    check('chk_delivery_orders_status', sql`${self.status} IN ${STATUSES}`),
    check('chk_delivery_orders_source', sql`${self.source} IN ('customer', 'operator', 'cashier')`),
    check('chk_delivery_orders_kind', sql`${self.kind} ~ '^[a-z][a-z0-9_]{1,39}$'`),
    check('chk_delivery_orders_payment', sql`${self.paymentMethod} IN ('cash', 'payme', 'click')`),
    check(
      'chk_delivery_orders_courier_kind',
      sql`${self.courierKind} IS NULL OR ${self.courierKind} IN ('platform', 'own')`,
    ),
    check(
      'chk_delivery_orders_money',
      sql`${self.goodsTotalTiyin} >= 0 AND ${self.deliveryFeeTiyin} >= 0 AND ${self.customerDeliveryFeeTiyin} >= 0 AND ${self.customerDeliveryFeeTiyin} <= ${self.deliveryFeeTiyin}`,
    ),
    check(
      'chk_delivery_orders_drop_point',
      sql`(${self.dropLat} IS NULL) = (${self.dropLon} IS NULL) AND (${self.dropLat} IS NULL OR (${self.dropLat} BETWEEN -90 AND 90 AND ${self.dropLon} BETWEEN -180 AND 180))`,
    ),
    check(
      'chk_delivery_orders_cancel_reason',
      sql`(${self.status} = 'cancelled') = (${self.cancelReason} IS NOT NULL)`,
    ),
  ],
);

/**
 * The unchangeable journal of an order: who moved it, when and where. The runtime role may only
 * insert and read (grants are written by hand in the migration).
 */
export const deliveryOrderTransitions = cloudSchemaRegistry.defineTable(
  { name: 'delivery_order_transitions', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: pgUuidV7('order_id').notNull(),
    /** Null for the row that records the creation of the order. */
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    actorKind: text('actor_kind').notNull(),
    actorId: text('actor_id'),
    reason: text('reason'),
    note: text('note'),
    lat: doublePrecision('lat'),
    lon: doublePrecision('lon'),
    /** When it happened on the device; differs from `created_at_ms` after an offline queue. */
    occurredAtMs: pgBigint('occurred_at_ms').notNull(),
  }),
  (self) => [
    index('idx_delivery_order_transitions_order').on(
      self.organizationId,
      self.orderId,
      self.createdAtMs,
    ),
    check('chk_delivery_order_transitions_to', sql`${self.toStatus} IN ${STATUSES}`),
    check(
      'chk_delivery_order_transitions_from',
      sql`${self.fromStatus} IS NULL OR ${self.fromStatus} IN ${STATUSES}`,
    ),
    check(
      'chk_delivery_order_transitions_actor',
      sql`${self.actorKind} IN ('customer', 'merchant', 'courier', 'operator', 'dispatcher', 'system')`,
    ),
  ],
);
