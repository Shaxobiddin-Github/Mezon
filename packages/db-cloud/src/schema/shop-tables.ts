import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * V2 / F5 first step: the online shop window ("onlayn vitrina"). Cloud-only (`LOCAL`) tables,
 * organization-scoped under RLS. The public page finds a shop by its slug only through the
 * SECURITY DEFINER function `shop_lookup_slug`; everything after that runs under the tenant.
 *
 * - `cloud_shops`: one per store; the public link is `/s/<slug>`. Off until the owner enables it.
 * - `cloud_shop_products`: the products the owner put on sale online ("savdoga chiqarilgan").
 *   Name, price and stock always come from the synced `products` / `stock_moves`, never copied.
 * - `cloud_shop_orders` / `_lines`: what a customer ordered. Prices are fixed when the order is
 *   placed (server-side, from `products`); the shop hands it over through the kassa as usual.
 */
export const cloudShops = cloudSchemaRegistry.defineTable(
  { name: 'cloud_shops', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    storeId: text('store_id').notNull(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    phone: text('phone'),
    address: text('address'),
    about: text('about'),
    isEnabled: boolean('is_enabled').notNull().default(false),
    nextOrderNo: integer('next_order_no').notNull().default(1),
  }),
  (self) => [
    uniqueIndex('uidx_cloud_shops_slug').on(self.slug),
    uniqueIndex('uidx_cloud_shops_store').on(self.organizationId, self.storeId),
    check('chk_cloud_shops_slug', sql`${self.slug} ~ '^[a-z0-9][a-z0-9-]{2,39}$'`),
    check('chk_cloud_shops_title', sql`length(trim(${self.title})) BETWEEN 1 AND 80`),
    check('chk_cloud_shops_next_no', sql`${self.nextOrderNo} >= 1`),
  ],
);

export const cloudShopProducts = cloudSchemaRegistry.defineTable(
  { name: 'cloud_shop_products', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    productId: text('product_id').notNull(),
    isPublished: boolean('is_published').notNull().default(true),
  }),
  (self) => [
    uniqueIndex('uidx_cloud_shop_products_product').on(self.organizationId, self.productId),
  ],
);

export const cloudShopOrders = cloudSchemaRegistry.defineTable(
  { name: 'cloud_shop_orders', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    shopId: text('shop_id').notNull(),
    storeId: text('store_id').notNull(),
    orderNo: integer('order_no').notNull(),
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone').notNull(),
    fulfilment: text('fulfilment').notNull(),
    address: text('address'),
    note: text('note'),
    status: text('status').notNull(),
    totalTiyin: pgBigint('total_tiyin').notNull(),
    /** SHA-256 of the random token the customer keeps to see the order status. */
    accessTokenHash: text('access_token_hash').notNull(),
    /** Where the order came from: the public shop or staff in the cabinet (phone order). */
    channel: text('channel').notNull().default('online'),
    /** Delivery fee included in `total_tiyin` (0 for pickup or free delivery). */
    deliveryFeeTiyin: pgBigint('delivery_fee_tiyin')
      .notNull()
      .default(sql`0`),
    /** The merchant's delivery zone the shopper chose (its id in the setting), if any. */
    deliveryZone: text('delivery_zone'),
    /** How the customer pays at hand-over: cash, card (terminal) or transfer. */
    paymentMethod: text('payment_method').notNull().default('cash'),
    /** The merchant's own courier for this order (name and phone), set in the cabinet. */
    courierName: text('courier_name'),
    courierPhone: text('courier_phone'),
    /** SHA-256 of the courier's link token (the courier page needs no login). */
    courierTokenHash: text('courier_token_hash'),
    /** The cabinet user who gave the order to the courier (credited for courier-made changes). */
    courierAssignedBy: text('courier_assigned_by'),
    /** When the courier took the goods and handed them over, by the courier's phone clock. */
    pickedUpAtMs: pgBigint('picked_up_at_ms'),
    deliveredAtMs: pgBigint('delivered_at_ms'),
    /** Cash the courier says was collected from the customer. */
    cashCollectedTiyin: pgBigint('cash_collected_tiyin'),
    /** Stage 8: the highest age limit among the goods (the courier checks a document). */
    minAge: integer('min_age'),
    /** Stage 9: the B2B buyer who ordered (and the kassa customer behind it), if any. */
    b2bBuyerId: text('b2b_buyer_id'),
    customerId: text('customer_id'),
  }),
  (self) => [
    uniqueIndex('uidx_cloud_shop_orders_no').on(self.organizationId, self.shopId, self.orderNo),
    index('idx_cloud_shop_orders_status').on(self.organizationId, self.status, self.createdAtMs),
    check('chk_cloud_shop_orders_fulfilment', sql`${self.fulfilment} IN ('pickup', 'delivery')`),
    check(
      'chk_cloud_shop_orders_status',
      sql`${self.status} IN ('new', 'accepted', 'ready', 'done', 'cancelled')`,
    ),
    check('chk_cloud_shop_orders_total', sql`${self.totalTiyin} >= 0`),
    check('chk_cloud_shop_orders_channel', sql`${self.channel} IN ('online', 'cabinet')`),
    check('chk_cloud_shop_orders_delivery_fee', sql`${self.deliveryFeeTiyin} >= 0`),
    check(
      'chk_cloud_shop_orders_payment_method',
      sql`${self.paymentMethod} IN ('cash', 'card', 'transfer', 'credit')`,
    ),
    check(
      'chk_cloud_shop_orders_cash_collected',
      sql`${self.cashCollectedTiyin} IS NULL OR ${self.cashCollectedTiyin} >= 0`,
    ),
    check('chk_cloud_shop_orders_phone', sql`${self.customerPhone} ~ '^\\+?[0-9]{9,15}$'`),
  ],
);

export const cloudShopOrderLines = cloudSchemaRegistry.defineTable(
  { name: 'cloud_shop_order_lines', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: text('order_id').notNull(),
    productId: text('product_id').notNull(),
    name: text('name').notNull(),
    unit: text('unit').notNull(),
    qtyMilli: pgBigint('qty_milli').notNull(),
    priceTiyin: pgBigint('price_tiyin').notNull(),
    totalTiyin: pgBigint('total_tiyin').notNull(),
    /** Chosen modifiers [{groupId, optionId, name, priceTiyin, productId}]; included in price. */
    options: jsonb('options'),
    /** What the shopper asked for, kept when staff enter the weighed quantity (stage 6). */
    orderedQtyMilli: pgBigint('ordered_qty_milli'),
    weighedAtMs: pgBigint('weighed_at_ms'),
  }),
  (self) => [
    index('idx_cloud_shop_order_lines_order').on(self.organizationId, self.orderId),
    check('chk_cloud_shop_order_lines_qty', sql`${self.qtyMilli} > 0`),
    check(
      'chk_cloud_shop_order_lines_money',
      sql`${self.priceTiyin} >= 0 AND ${self.totalTiyin} >= 0`,
    ),
  ],
);

/**
 * What the merchant's courier did with an order, as sent from the courier page. The id is made on
 * the courier's phone, so a step queued offline and sent twice is stored once.
 */
export const cloudShopCourierEvents = cloudSchemaRegistry.defineTable(
  { name: 'cloud_shop_courier_events', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: text('order_id').notNull(),
    kind: text('kind').notNull(),
    /** When it happened on the courier's phone (may be well before it reached the server). */
    happenedAtMs: pgBigint('happened_at_ms').notNull(),
    amountTiyin: pgBigint('amount_tiyin'),
    note: text('note'),
  }),
  (self) => [
    index('idx_cloud_shop_courier_events_order').on(self.organizationId, self.orderId),
    check(
      'chk_cloud_shop_courier_events_kind',
      sql`${self.kind} IN ('picked_up', 'delivered', 'failed', 'cash_collected', 'age_checked')`,
    ),
    check(
      'chk_cloud_shop_courier_events_amount',
      sql`${self.amountTiyin} IS NULL OR ${self.amountTiyin} >= 0`,
    ),
  ],
);

/**
 * Stage 5 (prepared food): a published product's menu card. Modifier groups with options and
 * extra prices (validated by the contracts schema), the hours of the day it is served (minutes
 * from midnight, Tashkent; null = all day; from > to = over midnight), and preparation minutes
 * for the kitchen screen.
 */
export const cloudShopProductMenus = cloudSchemaRegistry.defineTable(
  { name: 'cloud_shop_product_menus', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    productId: text('product_id').notNull(),
    modifierGroups: jsonb('modifier_groups')
      .notNull()
      .default(sql`'[]'::jsonb`),
    availableFromMin: integer('available_from_min'),
    availableToMin: integer('available_to_min'),
    prepMinutes: integer('prep_minutes'),
  }),
  (self) => [
    uniqueIndex('uidx_cloud_shop_product_menus_product').on(self.organizationId, self.productId),
    check(
      'chk_cloud_shop_product_menus_hours',
      sql`(${self.availableFromMin} IS NULL AND ${self.availableToMin} IS NULL) OR (${self.availableFromMin} BETWEEN 0 AND 1439 AND ${self.availableToMin} BETWEEN 0 AND 1440)`,
    ),
    check(
      'chk_cloud_shop_product_menus_prep',
      sql`${self.prepMinutes} IS NULL OR ${self.prepMinutes} BETWEEN 0 AND 1440`,
    ),
  ],
);

/**
 * Stage 9 (online B2B): a wholesale buyer the merchant approved. It is a kassa customer
 * (`customers`, with its credit limit and debt ledger) given a personal shop link; with it the
 * shop shows wholesale prices (tiers, the buyer's discount) and, if allowed, takes orders on
 * credit up to the customer's limit.
 */
export const cloudB2bBuyers = cloudSchemaRegistry.defineTable(
  { name: 'cloud_b2b_buyers', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    customerId: text('customer_id').notNull(),
    companyName: text('company_name').notNull(),
    /** Taxpayer number (STIR / INN), for invoices. */
    tin: text('tin'),
    /** Discount off the price in basis points (500 = 5 %). */
    discountBp: integer('discount_bp').notNull().default(0),
    creditAllowed: boolean('credit_allowed').notNull().default(false),
    /** SHA-256 of the buyer's link token; a new link replaces it. */
    accessTokenHash: text('access_token_hash').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    note: text('note'),
  }),
  (self) => [
    uniqueIndex('uidx_cloud_b2b_buyers_customer').on(self.organizationId, self.customerId),
    uniqueIndex('uidx_cloud_b2b_buyers_token').on(self.accessTokenHash),
    check('chk_cloud_b2b_buyers_discount', sql`${self.discountBp} BETWEEN 0 AND 9000`),
    check('chk_cloud_b2b_buyers_company', sql`length(trim(${self.companyName})) BETWEEN 1 AND 120`),
  ],
);
