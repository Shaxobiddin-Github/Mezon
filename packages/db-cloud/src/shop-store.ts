import {
  DomainError,
  type ProductSaleRuleValues,
  type UnixMs,
  type UuidV7,
  assertSaleQuantity,
  parseUuidV7,
} from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export type ShopOrderStatus = 'new' | 'accepted' | 'ready' | 'done' | 'cancelled';
export type ShopFulfilment = 'pickup' | 'delivery';
/** `credit` = a B2B buyer's order on the kassa debt ledger (stage 9). */
export type ShopPaymentMethod = 'cash' | 'card' | 'transfer' | 'credit';

export interface ShopSettings {
  readonly id: string;
  readonly storeId: string;
  readonly slug: string;
  readonly title: string;
  readonly phone: string | null;
  readonly address: string | null;
  readonly about: string | null;
  readonly isEnabled: boolean;
}

interface SaleRuleColumns {
  readonly min_age: number | null;
  readonly prescription_required: boolean | null;
  readonly online_sale_allowed: boolean | null;
  readonly delivery_allowed: boolean | null;
  readonly qty_step: string | null;
  readonly min_qty: string | null;
  readonly approx_weight: boolean | null;
  readonly marking_required: boolean | null;
  readonly licence_kind: string | null;
}

/** Joined as `psr`; no row = no restriction. */
const SALE_RULE_JOIN = `LEFT JOIN product_sale_rules psr
                  ON psr.organization_id = p.organization_id AND psr.product_id = p.id
                 AND psr.deleted_at_ms IS NULL`;
const SALE_RULE_SELECT = `psr.min_age, psr.prescription_required, psr.online_sale_allowed,
                psr.delivery_allowed, psr.qty_step::text AS qty_step, psr.min_qty::text AS min_qty,
                psr.approx_weight, psr.marking_required, psr.licence_kind`;

/** Online shop: products kept for the kassa only, and prescription goods unless allowed. */
const onlineSaleFilter = (allowPrescription: boolean): string =>
  `COALESCE(psr.online_sale_allowed, TRUE)${
    allowPrescription ? '' : ' AND NOT COALESCE(psr.prescription_required, FALSE)'
  }`;

function saleRulesFromRow(r: SaleRuleColumns): ProductSaleRuleValues {
  return {
    minAge: r.min_age === null ? null : Number(r.min_age),
    prescriptionRequired: r.prescription_required === true,
    onlineSaleAllowed: r.online_sale_allowed !== false,
    deliveryAllowed: r.delivery_allowed !== false,
    qtyStep: r.qty_step === null ? null : BigInt(r.qty_step),
    minQty: r.min_qty === null ? null : BigInt(r.min_qty),
    approxWeight: r.approx_weight === true,
    markingRequired: r.marking_required === true,
    licenceKind: r.licence_kind,
  };
}

export interface ShopProductRow {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly priceTiyin: bigint;
  readonly categoryName: string | null;
  /** Stock in milli-units at the shop's store; null for unlimited (service) products. */
  readonly stockMilli: bigint | null;
  readonly isPublished: boolean;
  /** C21: `updated_at_ms` of the live product photo (cache key), null when there is none. */
  readonly imageStamp: string | null;
  /** False when the shop's branch took the product off sale (stop list). */
  readonly branchAvailable: boolean;
  /** The product's sale rules (no rule row = no restriction). */
  readonly rules: ProductSaleRuleValues;
}

export interface ShopOrderLineOption {
  readonly groupId: string;
  readonly optionId: string;
  readonly name: string;
  readonly priceTiyin: bigint;
  readonly productId: string | null;
}

export interface ShopOrderLineRow {
  /** Line id (empty until saved). */
  readonly id: string;
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly qtyMilli: bigint;
  /** Unit price with the chosen options. */
  readonly priceTiyin: bigint;
  readonly totalTiyin: bigint;
  readonly options: readonly ShopOrderLineOption[];
  /** Quantity the shopper ordered, set once staff entered the weighed quantity. */
  readonly orderedQtyMilli: bigint | null;
  readonly weighedAtMs: bigint | null;
}

/** A modifier group as stored (the contracts schema validated it; prices are tiyin strings). */
export interface ShopMenuGroup {
  readonly id: string;
  readonly name: string;
  readonly min: number;
  readonly max: number;
  readonly options: readonly {
    readonly id: string;
    readonly name: string;
    readonly price: string;
    readonly productId?: string | null;
    readonly available: boolean;
  }[];
}

export interface ShopProductMenuRow {
  readonly productId: string;
  readonly modifierGroups: readonly ShopMenuGroup[];
  readonly availableFromMin: number | null;
  readonly availableToMin: number | null;
  readonly prepMinutes: number | null;
}

/** Minute of the day in Uzbekistan (UTC+5 all year). */
export function tashkentMinuteOfDay(nowMs: bigint | number): number {
  const minutes = Math.floor(Number(nowMs) / 60_000) + 300;
  return ((minutes % 1440) + 1440) % 1440;
}

/** Whether `minute` is inside [from, to) (both null = always; from > to = over midnight). */
export function inServedHours(from: number | null, to: number | null, minute: number): boolean {
  if (from === null || to === null) return true;
  if (from === to) return true;
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

export interface ShopOrderRow {
  readonly id: string;
  readonly orderNo: number;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly fulfilment: ShopFulfilment;
  readonly address: string | null;
  readonly note: string | null;
  readonly status: ShopOrderStatus;
  readonly totalTiyin: bigint;
  readonly channel: 'online' | 'cabinet';
  readonly deliveryFeeTiyin: bigint;
  readonly deliveryZone: string | null;
  readonly paymentMethod: ShopPaymentMethod;
  readonly courierName: string | null;
  readonly courierPhone: string | null;
  /** The cabinet user who gave the order to the courier (null: the kassa did, or no courier). */
  readonly courierAssignedBy: string | null;
  readonly pickedUpAtMs: bigint | null;
  readonly deliveredAtMs: bigint | null;
  readonly cashCollectedTiyin: bigint | null;
  /** Stage 8: the highest age limit among the goods; null = none. */
  readonly minAge: number | null;
  /** Stage 9: the B2B buyer's company, if a B2B buyer ordered. */
  readonly b2bCompany: string | null;
  readonly createdAtMs: bigint;
  readonly updatedAtMs: bigint;
  readonly lines: readonly ShopOrderLineRow[];
}

export type ShopCourierEventKind =
  'picked_up' | 'delivered' | 'failed' | 'cash_collected' | 'age_checked';

export interface ShopCourierEventInput {
  /** Made on the courier's phone: the same step sent twice is stored once. */
  readonly id: UuidV7;
  readonly kind: ShopCourierEventKind;
  readonly happenedAtMs: bigint;
  readonly amountTiyin: bigint | null;
  readonly note: string | null;
}

export interface ShopCourierEventRow extends ShopCourierEventInput {
  readonly receivedAtMs: bigint;
}

/** What courier steps may do to the order's status (merchant settings). */
export interface ShopCourierEffects {
  /** "Took the goods" moves a new/accepted order to ready. */
  readonly pickupMarksReady: boolean;
  /** "Delivered" closes the order (done). */
  readonly deliveredClosesOrder: boolean;
}

export interface ShopLookup {
  readonly organizationId: UuidV7;
  readonly storeId: string;
  readonly shopId: string;
}

/** Order status moves the shop may make (forward only; cancel until handed over). */
export const SHOP_ORDER_TRANSITIONS: Readonly<Record<ShopOrderStatus, readonly ShopOrderStatus[]>> =
  {
    new: ['accepted', 'cancelled'],
    accepted: ['ready', 'cancelled'],
    ready: ['done', 'cancelled'],
    done: [],
    cancelled: [],
  };

const MAX_ORDER_LINES = 50;

/**
 * V2 / F5 online shop storage. The public side reaches a tenant ONLY through `lookupSlug`
 * (SECURITY DEFINER); every other call runs under `withPgTenantContext` (RLS).
 */
export class CloudShopStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async lookupSlug(slug: string): Promise<ShopLookup | null> {
    if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(slug)) return null;
    const res = await this.pool.query<{
      organization_id: string;
      store_id: string;
      shop_id: string;
    }>('SELECT organization_id, store_id, shop_id FROM shop_lookup_slug($1)', [slug]);
    const r = res.rows[0];
    return r
      ? { organizationId: parseUuidV7(r.organization_id), storeId: r.store_id, shopId: r.shop_id }
      : null;
  }

  /** The organization's shop (one per org for now: its first active store). */
  async getShop(organizationId: UuidV7): Promise<ShopSettings | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readShop(client, organizationId),
    );
  }

  async saveShop(params: {
    readonly organizationId: UuidV7;
    readonly slug: string;
    readonly title: string;
    readonly phone: string | null;
    readonly address: string | null;
    readonly about: string | null;
    readonly isEnabled: boolean;
    readonly nowMs: UnixMs;
  }): Promise<ShopSettings> {
    try {
      return await withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
        const existing = await readShop(client, params.organizationId);
        if (existing) {
          await client.query(
            `UPDATE cloud_shops SET slug = $2, title = $3, phone = $4, address = $5, about = $6,
                    is_enabled = $7, updated_at_ms = $8
              WHERE organization_id = $1 AND id = $9`,
            [
              params.organizationId,
              params.slug,
              params.title,
              params.phone,
              params.address,
              params.about,
              params.isEnabled,
              params.nowMs,
              existing.id,
            ],
          );
        } else {
          const store = await client.query<{ id: string }>(
            `SELECT id FROM cloud_stores WHERE organization_id = $1 AND is_active
              ORDER BY created_at_ms, id LIMIT 1`,
            [params.organizationId],
          );
          const storeId = store.rows[0]?.id;
          if (!storeId) throw new DomainError('STORE_NOT_FOUND', 'Organization has no store');
          await client.query(
            `INSERT INTO cloud_shops (id, organization_id, created_at_ms, updated_at_ms, store_id,
                    slug, title, phone, address, about, is_enabled)
             VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              this.nextId(),
              params.organizationId,
              params.nowMs,
              storeId,
              params.slug,
              params.title,
              params.phone,
              params.address,
              params.about,
              params.isEnabled,
            ],
          );
        }
        const saved = await readShop(client, params.organizationId);
        if (!saved) throw new Error('shop not saved');
        return saved;
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new DomainError('VALIDATION_ERROR', 'This shop link is taken', {
          details: { field: 'slug', reason: 'taken' },
        });
      }
      throw err;
    }
  }

  /** Cabinet: every active product with its online flag. Public: only published ones. */
  async listProducts(
    organizationId: UuidV7,
    storeId: string,
    onlyPublished: boolean,
    /** Public list only: whether prescription goods may be shown (merchant setting). */
    options: {
      readonly allowPrescription?: boolean;
      /** Stage 8: licence kinds that may be sold here online; null = no licence check. */
      readonly licenceKinds?: readonly string[] | null;
    } = {},
  ): Promise<ShopProductRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<
        {
          id: string;
          name: string;
          unit: string;
          sale_price: string;
          unlimited: boolean;
          category_name: string | null;
          branch_available: boolean;
          stock: string;
          is_published: boolean | null;
          image_stamp: string | null;
        } & SaleRuleColumns
      >(
        `SELECT p.id, p.name, p.unit, COALESCE(spo.sale_price, p.sale_price) AS sale_price,
                p.unlimited, c.name AS category_name, COALESCE(spo.is_available, TRUE) AS branch_available,
                ${SALE_RULE_SELECT},
                COALESCE((SELECT SUM(sm.qty_delta) FROM stock_moves sm
                           WHERE sm.organization_id = p.organization_id AND sm.product_id = p.id
                             AND sm.store_id = $2::uuid), 0) AS stock,
                sp.is_published,
                (SELECT pi.updated_at_ms::text FROM product_images pi
                  WHERE pi.organization_id = p.organization_id AND pi.product_id = p.id
                    AND pi.deleted_at_ms IS NULL
                  LIMIT 1) AS image_stamp
           FROM products p
           LEFT JOIN categories c ON c.id = p.category_id AND c.organization_id = p.organization_id
           LEFT JOIN cloud_shop_products sp
                  ON sp.organization_id = p.organization_id AND sp.product_id = p.id::text
           LEFT JOIN store_product_overrides spo
                  ON spo.organization_id = p.organization_id AND spo.product_id = p.id
                 AND spo.target_store_id = $2::uuid AND spo.variant_id IS NULL
                 AND spo.deleted_at_ms IS NULL
           ${SALE_RULE_JOIN}
          WHERE p.organization_id = $1 AND p.deleted_at_ms IS NULL AND NOT p.has_variants
            ${
              onlyPublished
                ? `AND sp.is_published IS TRUE AND COALESCE(spo.sale_price, p.sale_price) > 0
                   AND COALESCE(spo.is_available, TRUE) AND ${onlineSaleFilter(options.allowPrescription === true)}
                   AND ($3::text[] IS NULL OR psr.licence_kind IS NULL OR psr.licence_kind = ANY($3::text[]))`
                : ''
            }
          ORDER BY c.name NULLS LAST, p.name
          LIMIT 2000`,
        onlyPublished
          ? [organizationId, storeId, options.licenceKinds ?? null]
          : [organizationId, storeId],
      );
      return res.rows.map((r) => ({
        productId: r.id,
        name: r.name,
        unit: r.unit,
        priceTiyin: BigInt(r.sale_price),
        categoryName: r.category_name,
        stockMilli: r.unlimited ? null : BigInt(r.stock),
        isPublished: r.is_published === true,
        imageStamp: r.image_stamp,
        branchAvailable: r.branch_available,
        rules: saleRulesFromRow(r),
      }));
    });
  }

  /**
   * C21: the live photo of a product. With `onlyPublished`, only for a product that is on sale in
   * the online shop (the public page must not leak photos of hidden goods).
   */
  async getProductImage(
    organizationId: UuidV7,
    productId: UuidV7,
    onlyPublished: boolean,
  ): Promise<{ readonly mime: string; readonly dataBase64: string } | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ mime: string; data_base64: string }>(
        `SELECT pi.mime, pi.data_base64
           FROM product_images pi
           ${
             onlyPublished
               ? `JOIN cloud_shop_products sp ON sp.organization_id = pi.organization_id
                     AND sp.product_id = pi.product_id::text AND sp.is_published IS TRUE`
               : ''
           }
          WHERE pi.organization_id = $1 AND pi.product_id = $2::uuid AND pi.deleted_at_ms IS NULL
          LIMIT 1`,
        [organizationId, productId],
      );
      const row = res.rows[0];
      return row ? { mime: row.mime, dataBase64: row.data_base64 } : null;
    });
  }

  async setPublished(params: {
    readonly organizationId: UuidV7;
    readonly productIds: readonly UuidV7[];
    readonly isPublished: boolean;
    readonly nowMs: UnixMs;
  }): Promise<number> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      let changed = 0;
      for (const productId of params.productIds) {
        const exists = await client.query(
          'SELECT 1 FROM products WHERE organization_id = $1 AND id = $2 AND deleted_at_ms IS NULL',
          [params.organizationId, productId],
        );
        if (exists.rowCount === 0) continue;
        await client.query(
          `INSERT INTO cloud_shop_products (id, organization_id, created_at_ms, updated_at_ms,
                  product_id, is_published)
           VALUES ($1, $2, $3, $3, $4, $5)
           ON CONFLICT (organization_id, product_id)
           DO UPDATE SET is_published = EXCLUDED.is_published, updated_at_ms = EXCLUDED.updated_at_ms`,
          [this.nextId(), params.organizationId, params.nowMs, productId, params.isPublished],
        );
        changed += 1;
      }
      return changed;
    });
  }

  /**
   * A customer's order. Lines are priced HERE from `products` (the browser's prices are never
   * trusted); a product that is not published, has no price or lacks the stock is refused.
   */
  async placeOrder(params: {
    readonly shop: ShopLookup;
    readonly customerName: string;
    readonly customerPhone: string;
    readonly fulfilment: ShopFulfilment;
    readonly address: string | null;
    readonly note: string | null;
    readonly lines: readonly {
      readonly productId: UuidV7;
      readonly qtyMilli: bigint;
      /** Chosen modifier option ids (stage 5). */
      readonly options?: readonly string[];
    }[];
    readonly accessTokenHash: string;
    readonly nowMs: UnixMs;
    /** Ignore served hours of products (staff entering an order for later). */
    readonly ignoreServedHours?: boolean;
    /** Smallest goods total the merchant accepts (tiyin); 0 or absent = no minimum. */
    readonly minTotalTiyin?: bigint;
    /** The customer confirmed being old enough for age-limited goods. */
    readonly ageConfirmed?: boolean;
    /** Merchant setting: age-limited goods need that confirmation (default true). */
    readonly requireAgeConfirmation?: boolean;
    /** Merchant setting: prescription goods may be ordered online (default false). */
    readonly allowPrescription?: boolean;
    /** Staff entered it in the cabinet (phone order); default the public shop. */
    readonly channel?: 'online' | 'cabinet';
    /** Delivery: the fee (tiyin), waived when the goods total reaches `freeFromTiyin` (> 0). */
    readonly delivery?: {
      readonly feeTiyin: bigint;
      readonly freeFromTiyin: bigint;
      readonly zone: string | null;
    };
    readonly paymentMethod?: ShopPaymentMethod;
    /**
     * Stage 8: licence kinds that may be sold (a permit in force and allowed online here) and
     * that may be delivered. Absent = no licence check.
     */
    readonly licence?: {
      readonly sellableKinds: readonly string[];
      readonly deliverableKinds: readonly string[];
    };
    /**
     * Stage 9: a B2B buyer's order: wholesale tiers, the buyer's discount, and on `credit` the
     * credit still free (the order total must fit).
     */
    readonly b2b?: {
      readonly buyerId: string;
      readonly customerId: string;
      readonly discountBp: number;
      readonly creditLeftTiyin: bigint;
    };
    /** Stage 9: wholesale tiers for every shopper, not only B2B buyers. */
    readonly tiersForAll?: boolean;
  }): Promise<ShopOrderRow> {
    if (params.lines.length === 0 || params.lines.length > MAX_ORDER_LINES) {
      throw new DomainError('VALIDATION_ERROR', 'An order needs 1-50 lines');
    }
    const orgId = params.shop.organizationId;
    return withPgTenantContext(this.pool, orgId, async (_tx, client) => {
      // One line per product and chosen options; stock is checked per product.
      const merged = new Map<string, { productId: string; options: string[]; qtyMilli: bigint }>();
      const perProduct = new Map<string, bigint>();
      for (const l of params.lines) {
        const options = [...new Set(l.options ?? [])].sort();
        const key = `${l.productId}|${options.join(',')}`;
        const cur = merged.get(key);
        merged.set(key, {
          productId: l.productId,
          options,
          qtyMilli: (cur?.qtyMilli ?? 0n) + l.qtyMilli,
        });
        perProduct.set(l.productId, (perProduct.get(l.productId) ?? 0n) + l.qtyMilli);
      }
      const ids = [...perProduct.keys()];
      const menus = await readMenus(client, orgId, ids);
      const minute = tashkentMinuteOfDay(params.nowMs);
      const res = await client.query<
        {
          id: string;
          name: string;
          unit: string;
          sale_price: string;
          unlimited: boolean;
          stock: string;
        } & SaleRuleColumns
      >(
        `SELECT p.id, p.name, p.unit, COALESCE(spo.sale_price, p.sale_price) AS sale_price,
                p.unlimited, ${SALE_RULE_SELECT},
                COALESCE((SELECT SUM(sm.qty_delta) FROM stock_moves sm
                           WHERE sm.organization_id = p.organization_id AND sm.product_id = p.id
                             AND sm.store_id = $3::uuid), 0) AS stock
           FROM products p
           JOIN cloud_shop_products sp
             ON sp.organization_id = p.organization_id AND sp.product_id = p.id::text
           LEFT JOIN store_product_overrides spo
                  ON spo.organization_id = p.organization_id AND spo.product_id = p.id
                 AND spo.target_store_id = $3::uuid AND spo.variant_id IS NULL
                 AND spo.deleted_at_ms IS NULL
           ${SALE_RULE_JOIN}
          WHERE p.organization_id = $1 AND p.id = ANY($2::uuid[]) AND p.deleted_at_ms IS NULL
            AND sp.is_published AND COALESCE(spo.sale_price, p.sale_price) > 0
            AND COALESCE(spo.is_available, TRUE) AND NOT p.has_variants
            AND ${onlineSaleFilter(params.allowPrescription === true)}`,
        [orgId, ids, params.shop.storeId],
      );
      const byId = new Map(res.rows.map((r) => [r.id, r]));
      const tiers =
        params.b2b !== undefined || params.tiersForAll === true
          ? await readPriceTiers(client, orgId, ids)
          : new Map<string, PriceTier[]>();
      const lines: ShopOrderLineRow[] = [];
      const unavailable: string[] = [];
      let total = 0n;
      const notNow: string[] = [];
      let minAge: number | null = null;
      for (const { productId, options: chosen, qtyMilli } of merged.values()) {
        const p = byId.get(productId);
        if (!p) {
          unavailable.push(productId);
          continue;
        }
        const menu = menus.get(productId);
        if (
          menu !== undefined &&
          params.ignoreServedHours !== true &&
          !inServedHours(menu.availableFromMin, menu.availableToMin, minute)
        ) {
          notNow.push(productId);
          continue;
        }
        const options = pickOptions(menu?.modifierGroups ?? [], chosen, productId);
        if ((p.unit === 'dona' || p.unit === 'qadoq') && qtyMilli % 1000n !== 0n) {
          throw new DomainError('INVALID_UNIT_QUANTITY', 'Whole units only for this product');
        }
        const rules = saleRulesFromRow(p);
        assertSaleQuantity(rules, qtyMilli);
        const kind = rules.licenceKind;
        if (kind !== null && params.licence && !params.licence.sellableKinds.includes(kind)) {
          throw new DomainError('LICENCE_REQUIRED', 'This product needs a licence in force', {
            details: { productIds: [productId], licenceKind: kind },
          });
        }
        if (
          params.fulfilment === 'delivery' &&
          (!rules.deliveryAllowed ||
            (kind !== null && params.licence && !params.licence.deliverableKinds.includes(kind)))
        ) {
          throw new DomainError('DELIVERY_NOT_ALLOWED', 'This product is for pickup only', {
            details: { productIds: [productId] },
          });
        }
        if (
          rules.minAge !== null &&
          params.requireAgeConfirmation !== false &&
          params.ageConfirmed !== true
        ) {
          throw new DomainError('AGE_CONFIRMATION_REQUIRED', 'Confirm the age for this product', {
            details: { productIds: [productId], minAge: rules.minAge },
          });
        }
        if (rules.minAge !== null) minAge = Math.max(minAge ?? 0, rules.minAge);
        if (!p.unlimited && BigInt(p.stock) < (perProduct.get(productId) ?? qtyMilli)) {
          if (!unavailable.includes(productId)) unavailable.push(productId);
          continue;
        }
        const price =
          b2bUnitPrice(
            BigInt(p.sale_price),
            tiers.get(productId) ?? [],
            perProduct.get(productId) ?? qtyMilli,
            params.b2b?.discountBp ?? 0,
          ) + options.reduce((a, o) => a + o.priceTiyin, 0n);
        const lineTotal = (price * qtyMilli + 500n) / 1000n;
        total += lineTotal;
        lines.push({
          id: '',
          orderedQtyMilli: null,
          weighedAtMs: null,
          productId,
          name: p.name,
          unit: p.unit,
          qtyMilli,
          priceTiyin: price,
          totalTiyin: lineTotal,
          options,
        });
      }
      if (notNow.length > 0) {
        throw new DomainError('NOT_SERVED_NOW', 'Some products are not served at this hour', {
          details: { productIds: notNow },
        });
      }
      if (unavailable.length > 0) {
        throw new DomainError('INSUFFICIENT_STOCK', 'Some products are not available', {
          details: { productIds: unavailable },
        });
      }
      const minTotal = params.minTotalTiyin ?? 0n;
      if (total < minTotal) {
        throw new DomainError('ORDER_BELOW_MINIMUM', 'The order total is below the minimum', {
          details: { minTotal: minTotal.toString(), total: total.toString() },
        });
      }
      const delivery = params.fulfilment === 'delivery' ? params.delivery : undefined;
      const deliveryFee =
        delivery === undefined || (delivery.freeFromTiyin > 0n && total >= delivery.freeFromTiyin)
          ? 0n
          : delivery.feeTiyin;
      if (params.paymentMethod === 'credit') {
        const left = params.b2b?.creditLeftTiyin ?? 0n;
        if (params.b2b === undefined || total + deliveryFee > left) {
          throw new DomainError('CREDIT_LIMIT_EXCEEDED', 'The order does not fit the credit left', {
            details: { creditLeft: left.toString(), total: (total + deliveryFee).toString() },
          });
        }
      }
      const no = await client.query<{ n: number }>(
        `UPDATE cloud_shops SET next_order_no = next_order_no + 1, updated_at_ms = $3
          WHERE organization_id = $1 AND id = $2 AND is_enabled
          RETURNING next_order_no - 1 AS n`,
        [orgId, params.shop.shopId, params.nowMs],
      );
      const orderNo = no.rows[0]?.n;
      if (orderNo === undefined) throw new DomainError('STORE_NOT_FOUND', 'Shop is closed');
      const orderId = this.nextId();
      await client.query(
        `INSERT INTO cloud_shop_orders (id, organization_id, created_at_ms, updated_at_ms, shop_id,
                store_id, order_no, customer_name, customer_phone, fulfilment, address, note, status,
                total_tiyin, access_token_hash, channel, delivery_fee_tiyin, delivery_zone,
                payment_method, min_age, b2b_buyer_id, customer_id)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'new', $12, $13, $14, $15, $16,
                 $17, $18, $19, $20)`,
        [
          orderId,
          orgId,
          params.nowMs,
          params.shop.shopId,
          params.shop.storeId,
          orderNo,
          params.customerName,
          params.customerPhone,
          params.fulfilment,
          params.address,
          params.note,
          total + deliveryFee,
          params.accessTokenHash,
          params.channel ?? 'online',
          deliveryFee,
          delivery?.zone ?? null,
          params.paymentMethod ?? 'cash',
          minAge,
          params.b2b?.buyerId ?? null,
          params.b2b?.customerId ?? null,
        ],
      );
      for (const l of lines) {
        await client.query(
          `INSERT INTO cloud_shop_order_lines (id, organization_id, created_at_ms, updated_at_ms,
                  order_id, product_id, name, unit, qty_milli, price_tiyin, total_tiyin, options)
           VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            this.nextId(),
            orgId,
            params.nowMs,
            orderId,
            l.productId,
            l.name,
            l.unit,
            l.qtyMilli,
            l.priceTiyin,
            l.totalTiyin,
            l.options.length === 0
              ? null
              : JSON.stringify(
                  l.options.map((o) => ({ ...o, priceTiyin: o.priceTiyin.toString() })),
                ),
          ],
        );
      }
      const order = await readOrder(client, orgId, orderId);
      if (!order) throw new Error('order not saved');
      return order;
    });
  }

  /** Public status check: the order is shown only with its access token (hash match). */
  async getOrderForCustomer(
    shop: ShopLookup,
    orderId: UuidV7,
    accessTokenHash: string,
  ): Promise<ShopOrderRow | null> {
    return withPgTenantContext(this.pool, shop.organizationId, async (_tx, client) => {
      const ok = await client.query(
        `SELECT 1 FROM cloud_shop_orders
          WHERE organization_id = $1 AND id = $2 AND shop_id = $3 AND access_token_hash = $4`,
        [shop.organizationId, orderId, shop.shopId, accessTokenHash],
      );
      return ok.rowCount === 0 ? null : readOrder(client, shop.organizationId, orderId);
    });
  }

  async listOrders(
    organizationId: UuidV7,
    status: ShopOrderStatus | 'open' | 'all',
  ): Promise<ShopOrderRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const where =
        status === 'all'
          ? ''
          : status === 'open'
            ? `AND status IN ('new', 'accepted', 'ready')`
            : 'AND status = $2';
      const res = await client.query<{ id: string }>(
        `SELECT id FROM cloud_shop_orders WHERE organization_id = $1 ${where}
          ORDER BY created_at_ms DESC LIMIT 200`,
        status === 'all' || status === 'open' ? [organizationId] : [organizationId, status],
      );
      const out: ShopOrderRow[] = [];
      for (const r of res.rows) {
        const o = await readOrder(client, organizationId, r.id);
        if (o) out.push(o);
      }
      return out;
    });
  }

  /**
   * The merchant's own courier for an open order (null clears it). A new courier gets a new link:
   * `tokenHash` replaces the old one, so a link given to the previous courier stops working.
   */
  async setOrderCourier(params: {
    readonly organizationId: UuidV7;
    readonly orderId: UuidV7;
    readonly courier: { readonly name: string; readonly phone: string | null } | null;
    /** SHA-256 of the courier link token (ignored when the courier is cleared). */
    readonly tokenHash?: string | null;
    /** The cabinet user who assigned the courier; null when the kassa did. */
    readonly assignedBy?: string | null;
    /** Only orders of this branch (a kassa may touch only its own store's orders). */
    readonly storeId?: string;
    readonly nowMs: UnixMs;
  }): Promise<ShopOrderRow> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      const c = params.courier;
      const upd = await client.query(
        `UPDATE cloud_shop_orders
            SET courier_name = $3, courier_phone = $4, courier_token_hash = $5,
                courier_assigned_by = $6, updated_at_ms = $7
          WHERE organization_id = $1 AND id = $2 AND status IN ('new', 'accepted', 'ready')
            AND ($8::text IS NULL OR store_id = $8)`,
        [
          params.organizationId,
          params.orderId,
          c?.name ?? null,
          c?.phone ?? null,
          c === null ? null : (params.tokenHash ?? null),
          c === null ? null : (params.assignedBy ?? null),
          params.nowMs,
          params.storeId ?? null,
        ],
      );
      if (upd.rowCount !== 1) {
        const cur = await readOrder(client, params.organizationId, params.orderId);
        if (!cur || (params.storeId !== undefined && !(await sameStore(client, params)))) {
          throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
        }
        throw new DomainError('ORDER_INVALID_TRANSITION', 'The order is already closed');
      }
      const next = await readOrder(client, params.organizationId, params.orderId);
      if (!next) throw new Error('order vanished');
      return next;
    });
  }

  /** The order a courier link opens, only with its token (null: wrong link or courier changed). */
  async getOrderForCourier(
    shop: ShopLookup,
    orderId: UuidV7,
    tokenHash: string,
  ): Promise<ShopOrderRow | null> {
    return withPgTenantContext(this.pool, shop.organizationId, async (_tx, client) => {
      const ok = await client.query(
        `SELECT 1 FROM cloud_shop_orders
          WHERE organization_id = $1 AND id = $2 AND shop_id = $3 AND courier_token_hash = $4`,
        [shop.organizationId, orderId, shop.shopId, tokenHash],
      );
      return ok.rowCount === 0 ? null : readOrder(client, shop.organizationId, orderId);
    });
  }

  /**
   * Stores the courier's steps (each once, by its phone-made id) and applies them to the order:
   * times, collected cash and, per the merchant's settings, the status. A step that no longer
   * fits (the order was cancelled meanwhile) is still kept in the log for the merchant to see.
   * Returns the order after the steps and how many steps were new.
   */
  async recordCourierEvents(params: {
    readonly organizationId: UuidV7;
    readonly orderId: UuidV7;
    readonly events: readonly ShopCourierEventInput[];
    readonly effects: ShopCourierEffects;
    readonly nowMs: UnixMs;
  }): Promise<{ readonly order: ShopOrderRow; readonly accepted: number }> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      const org = params.organizationId;
      await client.query(
        'SELECT id FROM cloud_shop_orders WHERE organization_id = $1 AND id = $2 FOR UPDATE',
        [org, params.orderId],
      );
      let accepted = 0;
      const sorted = [...params.events].sort((a, b) =>
        a.happenedAtMs < b.happenedAtMs ? -1 : a.happenedAtMs > b.happenedAtMs ? 1 : 0,
      );
      for (const e of sorted) {
        const ins = await client.query(
          `INSERT INTO cloud_shop_courier_events
             (id, organization_id, created_at_ms, updated_at_ms, order_id, kind, happened_at_ms,
              amount_tiyin, note)
           VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
          [e.id, org, params.nowMs, params.orderId, e.kind, e.happenedAtMs, e.amountTiyin, e.note],
        );
        if (ins.rowCount !== 1) continue;
        accepted += 1;
        const cur = await readOrder(client, org, params.orderId);
        if (!cur) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
        if (e.kind === 'picked_up') {
          const status =
            params.effects.pickupMarksReady && (cur.status === 'new' || cur.status === 'accepted')
              ? 'ready'
              : cur.status;
          await client.query(
            `UPDATE cloud_shop_orders
                SET picked_up_at_ms = COALESCE(picked_up_at_ms, $3), status = $4, updated_at_ms = $5
              WHERE organization_id = $1 AND id = $2`,
            [org, params.orderId, e.happenedAtMs, status, params.nowMs],
          );
        } else if (e.kind === 'delivered') {
          const closes =
            params.effects.deliveredClosesOrder &&
            cur.status !== 'cancelled' &&
            cur.status !== 'done';
          await client.query(
            `UPDATE cloud_shop_orders
                SET delivered_at_ms = COALESCE(delivered_at_ms, $3),
                    picked_up_at_ms = COALESCE(picked_up_at_ms, $3),
                    status = $4, updated_at_ms = $5
              WHERE organization_id = $1 AND id = $2`,
            [org, params.orderId, e.happenedAtMs, closes ? 'done' : cur.status, params.nowMs],
          );
        } else if (e.kind === 'cash_collected' && e.amountTiyin !== null) {
          await client.query(
            `UPDATE cloud_shop_orders
                SET cash_collected_tiyin = COALESCE(cash_collected_tiyin, 0) + $3, updated_at_ms = $4
              WHERE organization_id = $1 AND id = $2`,
            [org, params.orderId, e.amountTiyin, params.nowMs],
          );
        }
      }
      const order = await readOrder(client, org, params.orderId);
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
      return { order, accepted };
    });
  }

  /** The courier's steps for an order, oldest first. */
  async listCourierEvents(organizationId: UuidV7, orderId: UuidV7): Promise<ShopCourierEventRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        kind: ShopCourierEventKind;
        happened_at_ms: string;
        amount_tiyin: string | null;
        note: string | null;
        created_at_ms: string;
      }>(
        `SELECT id, kind, happened_at_ms, amount_tiyin, note, created_at_ms
           FROM cloud_shop_courier_events WHERE organization_id = $1 AND order_id = $2
          ORDER BY happened_at_ms, id`,
        [organizationId, orderId],
      );
      return res.rows.map((r) => ({
        id: parseUuidV7(r.id),
        kind: r.kind,
        happenedAtMs: BigInt(r.happened_at_ms),
        amountTiyin: r.amount_tiyin === null ? null : BigInt(r.amount_tiyin),
        note: r.note,
        receivedAtMs: BigInt(r.created_at_ms),
      }));
    });
  }

  /**
   * One branch's orders for its kassa: every open one, plus those closed since `closedSinceMs`
   * (so the kassa sees an order finish elsewhere and drops it). Newest first, at most 200.
   */
  async listStoreOrders(
    organizationId: UuidV7,
    storeId: string,
    closedSinceMs: bigint,
  ): Promise<ShopOrderRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ id: string }>(
        `SELECT id FROM cloud_shop_orders
          WHERE organization_id = $1 AND store_id = $2
            AND (status IN ('new', 'accepted', 'ready') OR updated_at_ms >= $3)
          ORDER BY created_at_ms DESC LIMIT 200`,
        [organizationId, storeId, closedSinceMs],
      );
      const out: ShopOrderRow[] = [];
      for (const r of res.rows) {
        const o = await readOrder(client, organizationId, r.id);
        if (o) out.push(o);
      }
      return out;
    });
  }

  /** Stage 9: wholesale price tiers of the given products (or all), lowest quantity first. */
  async getPriceTiers(
    organizationId: UuidV7,
    productIds: readonly string[] | null = null,
  ): Promise<Map<string, PriceTier[]>> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readPriceTiers(client, organizationId, productIds),
    );
  }

  /** Menu cards (modifiers, served hours, preparation) of the given products, or all. */
  async getMenus(
    organizationId: UuidV7,
    productIds: readonly string[] | null = null,
  ): Promise<Map<string, ShopProductMenuRow>> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readMenus(client, organizationId, productIds),
    );
  }

  /** Saves a product's menu card (the caller validated it). */
  async saveMenu(params: {
    readonly organizationId: UuidV7;
    readonly menu: ShopProductMenuRow;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    const m = params.menu;
    await withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      await client.query(
        `INSERT INTO cloud_shop_product_menus (id, organization_id, created_at_ms, updated_at_ms,
                product_id, modifier_groups, available_from_min, available_to_min, prep_minutes)
         VALUES ($1, $2, $3, $3, $4, $5::jsonb, $6, $7, $8)
         ON CONFLICT (organization_id, product_id) DO UPDATE
            SET modifier_groups = EXCLUDED.modifier_groups,
                available_from_min = EXCLUDED.available_from_min,
                available_to_min = EXCLUDED.available_to_min,
                prep_minutes = EXCLUDED.prep_minutes,
                updated_at_ms = EXCLUDED.updated_at_ms`,
        [
          this.nextId(),
          params.organizationId,
          params.nowMs,
          m.productId,
          JSON.stringify(m.modifierGroups),
          m.availableFromMin,
          m.availableToMin,
          m.prepMinutes,
        ],
      );
    });
  }

  /**
   * Stage 6: staff enter what the goods really weighed. Each line's quantity and total follow
   * the scale (the ordered quantity is kept); the order total is the new goods total plus the
   * delivery fee. Only goods sold by measure, only while the order is open. A weight above the
   * merchant's allowed overweight needs `allowOver` (staff asked the customer).
   */
  async weighOrderLines(params: {
    readonly organizationId: UuidV7;
    readonly orderId: UuidV7;
    readonly weights: readonly { readonly lineId: string; readonly qtyMilli: bigint }[];
    /** Largest overweight in percent without the customer's yes; null = no limit. */
    readonly maxOverPercent: number | null;
    readonly allowOver: boolean;
    /** Only orders of this branch (kassa). */
    readonly storeId?: string;
    readonly nowMs: UnixMs;
  }): Promise<ShopOrderRow> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      const org = params.organizationId;
      const cur = await readOrder(client, org, params.orderId);
      if (!cur || (params.storeId !== undefined && !(await sameStore(client, params)))) {
        throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
      }
      if (cur.status !== 'new' && cur.status !== 'accepted' && cur.status !== 'ready') {
        throw new DomainError('ORDER_INVALID_TRANSITION', 'The order is already closed');
      }
      const over: string[] = [];
      for (const w of params.weights) {
        const line = cur.lines.find((l) => l.id === w.lineId);
        if (line === undefined) throw new DomainError('VALIDATION_ERROR', 'Unknown order line');
        if (line.unit === 'dona' || line.unit === 'qadoq') {
          throw new DomainError('INVALID_UNIT_QUANTITY', 'Only goods sold by measure are weighed');
        }
        if (w.qtyMilli <= 0n || w.qtyMilli > 1_000_000_000n) {
          throw new DomainError('VALIDATION_ERROR', 'Weight out of range');
        }
        const ordered = line.orderedQtyMilli ?? line.qtyMilli;
        if (
          params.maxOverPercent !== null &&
          !params.allowOver &&
          w.qtyMilli * 100n > ordered * BigInt(100 + params.maxOverPercent)
        ) {
          over.push(line.id);
        }
      }
      if (over.length > 0) {
        throw new DomainError('WEIGHT_OVER_LIMIT', 'Weighed more than allowed; ask the customer', {
          details: { lineIds: over, maxOverPercent: params.maxOverPercent },
        });
      }
      for (const w of params.weights) {
        await client.query(
          `UPDATE cloud_shop_order_lines
              SET ordered_qty_milli = COALESCE(ordered_qty_milli, qty_milli),
                  qty_milli = $4,
                  total_tiyin = (price_tiyin * $4 + 500) / 1000,
                  weighed_at_ms = $5, updated_at_ms = $5
            WHERE organization_id = $1 AND order_id = $2 AND id = $3`,
          [org, params.orderId, w.lineId, w.qtyMilli, params.nowMs],
        );
      }
      await client.query(
        `UPDATE cloud_shop_orders o
            SET total_tiyin = o.delivery_fee_tiyin + COALESCE(
                  (SELECT SUM(l.total_tiyin) FROM cloud_shop_order_lines l
                    WHERE l.organization_id = o.organization_id AND l.order_id = o.id::text), 0),
                updated_at_ms = $3
          WHERE o.organization_id = $1 AND o.id = $2`,
        [org, params.orderId, params.nowMs],
      );
      const next = await readOrder(client, org, params.orderId);
      if (!next) throw new Error('order vanished');
      return next;
    });
  }

  async setOrderStatus(params: {
    readonly organizationId: UuidV7;
    readonly orderId: UuidV7;
    readonly status: ShopOrderStatus;
    /** Only orders of this branch (a kassa may touch only its own store's orders). */
    readonly storeId?: string;
    readonly nowMs: UnixMs;
  }): Promise<ShopOrderRow> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      const cur = await readOrder(client, params.organizationId, params.orderId);
      if (!cur || (params.storeId !== undefined && !(await sameStore(client, params)))) {
        throw new DomainError('ORDER_NOT_FOUND', 'Order not found');
      }
      if (!SHOP_ORDER_TRANSITIONS[cur.status].includes(params.status)) {
        throw new DomainError(
          'ORDER_INVALID_TRANSITION',
          `Cannot move ${cur.status} → ${params.status}`,
        );
      }
      const upd = await client.query(
        `UPDATE cloud_shop_orders SET status = $3, updated_at_ms = $4
          WHERE organization_id = $1 AND id = $2 AND status = $5`,
        [params.organizationId, params.orderId, params.status, params.nowMs, cur.status],
      );
      if (upd.rowCount !== 1) {
        throw new DomainError('ORDER_INVALID_TRANSITION', 'The order changed meanwhile');
      }
      const next = await readOrder(client, params.organizationId, params.orderId);
      if (!next) throw new Error('order vanished');
      return next;
    });
  }
}

/**
 * The chosen options of one line, checked against the product's menu: each id belongs to the
 * menu and is not stopped, and every group gets between its min and max picks.
 */
function pickOptions(
  groups: readonly ShopMenuGroup[],
  chosen: readonly string[],
  productId: string,
): ShopOrderLineOption[] {
  const out: ShopOrderLineOption[] = [];
  const left = new Set(chosen);
  for (const g of groups) {
    let picked = 0;
    for (const o of g.options) {
      if (!left.has(o.id)) continue;
      left.delete(o.id);
      if (!o.available) {
        throw new DomainError('OPTION_NOT_AVAILABLE', 'This option ran out', {
          details: { productIds: [productId], optionId: o.id },
        });
      }
      picked += 1;
      out.push({
        groupId: g.id,
        optionId: o.id,
        name: o.name,
        priceTiyin: BigInt(o.price),
        productId: o.productId ?? null,
      });
    }
    if (picked < g.min || picked > g.max) {
      throw new DomainError('OPTIONS_INVALID', `Pick ${g.min}-${g.max} in ${g.name}`, {
        details: { productIds: [productId], groupId: g.id, min: g.min, max: g.max },
      });
    }
  }
  if (left.size > 0) {
    throw new DomainError('OPTIONS_INVALID', 'Unknown option for this product', {
      details: { productIds: [productId], optionIds: [...left] },
    });
  }
  return out;
}

async function readMenus(
  client: pg.PoolClient,
  organizationId: UuidV7,
  productIds: readonly string[] | null,
): Promise<Map<string, ShopProductMenuRow>> {
  const res = await client.query<{
    product_id: string;
    modifier_groups: ShopMenuGroup[];
    available_from_min: number | null;
    available_to_min: number | null;
    prep_minutes: number | null;
  }>(
    `SELECT product_id, modifier_groups, available_from_min, available_to_min, prep_minutes
       FROM cloud_shop_product_menus
      WHERE organization_id = $1 AND ($2::text[] IS NULL OR product_id = ANY($2::text[]))`,
    [organizationId, productIds],
  );
  return new Map(
    res.rows.map((r) => [
      r.product_id,
      {
        productId: r.product_id,
        modifierGroups: r.modifier_groups,
        availableFromMin: r.available_from_min,
        availableToMin: r.available_to_min,
        prepMinutes: r.prep_minutes,
      },
    ]),
  );
}

export interface PriceTier {
  readonly minQtyMilli: bigint;
  readonly priceTiyin: bigint;
}

/**
 * Stage 9: a unit price for a wholesale buyer: the best tier the quantity reaches (never above
 * the shelf price), then the buyer's discount in basis points, rounded to the tiyin.
 */
export function b2bUnitPrice(
  shelfTiyin: bigint,
  tiers: readonly PriceTier[],
  qtyMilli: bigint,
  discountBp: number,
): bigint {
  let base = shelfTiyin;
  for (const t of tiers) {
    if (qtyMilli >= t.minQtyMilli && t.priceTiyin < base) base = t.priceTiyin;
  }
  if (discountBp <= 0) return base;
  return (base * BigInt(10_000 - discountBp) + 5_000n) / 10_000n;
}

async function readPriceTiers(
  client: pg.PoolClient,
  organizationId: UuidV7,
  productIds: readonly string[] | null,
): Promise<Map<string, PriceTier[]>> {
  const res = await client.query<{ product_id: string; min_qty: string; unit_price: string }>(
    `SELECT product_id, min_qty::text AS min_qty, unit_price::text AS unit_price
       FROM product_price_tiers
      WHERE organization_id = $1 AND deleted_at_ms IS NULL
        AND ($2::uuid[] IS NULL OR product_id = ANY($2::uuid[]))
      ORDER BY product_id, min_qty`,
    [organizationId, productIds],
  );
  const out = new Map<string, PriceTier[]>();
  for (const r of res.rows) {
    const list = out.get(r.product_id) ?? [];
    list.push({ minQtyMilli: BigInt(r.min_qty), priceTiyin: BigInt(r.unit_price) });
    out.set(r.product_id, list);
  }
  return out;
}

async function sameStore(
  client: pg.PoolClient,
  p: { readonly organizationId: UuidV7; readonly orderId: UuidV7; readonly storeId?: string },
): Promise<boolean> {
  const res = await client.query(
    'SELECT 1 FROM cloud_shop_orders WHERE organization_id = $1 AND id = $2 AND store_id = $3',
    [p.organizationId, p.orderId, p.storeId ?? ''],
  );
  return res.rowCount === 1;
}

async function readShop(
  client: pg.PoolClient,
  organizationId: UuidV7,
): Promise<ShopSettings | null> {
  const res = await client.query<{
    id: string;
    store_id: string;
    slug: string;
    title: string;
    phone: string | null;
    address: string | null;
    about: string | null;
    is_enabled: boolean;
  }>(
    `SELECT id, store_id, slug, title, phone, address, about, is_enabled FROM cloud_shops
      WHERE organization_id = $1 ORDER BY created_at_ms LIMIT 1`,
    [organizationId],
  );
  const r = res.rows[0];
  return r
    ? {
        id: r.id,
        storeId: r.store_id,
        slug: r.slug,
        title: r.title,
        phone: r.phone,
        address: r.address,
        about: r.about,
        isEnabled: r.is_enabled,
      }
    : null;
}

async function readOrder(
  client: pg.PoolClient,
  organizationId: UuidV7,
  orderId: string,
): Promise<ShopOrderRow | null> {
  const res = await client.query<{
    id: string;
    order_no: number;
    customer_name: string;
    customer_phone: string;
    fulfilment: ShopFulfilment;
    address: string | null;
    note: string | null;
    status: ShopOrderStatus;
    total_tiyin: string;
    channel: 'online' | 'cabinet';
    delivery_fee_tiyin: string;
    delivery_zone: string | null;
    payment_method: ShopPaymentMethod;
    courier_name: string | null;
    courier_phone: string | null;
    courier_assigned_by: string | null;
    picked_up_at_ms: string | null;
    delivered_at_ms: string | null;
    cash_collected_tiyin: string | null;
    min_age: number | null;
    b2b_company: string | null;
    created_at_ms: string;
    updated_at_ms: string;
  }>(
    `SELECT id, order_no, customer_name, customer_phone, fulfilment, address, note, status,
            total_tiyin, channel, delivery_fee_tiyin, delivery_zone, payment_method, courier_name,
            courier_phone, courier_assigned_by, picked_up_at_ms, delivered_at_ms,
            cash_collected_tiyin, min_age, created_at_ms, updated_at_ms,
            (SELECT b.company_name FROM cloud_b2b_buyers b
              WHERE b.organization_id = cloud_shop_orders.organization_id
                AND b.id::text = cloud_shop_orders.b2b_buyer_id) AS b2b_company
       FROM cloud_shop_orders WHERE organization_id = $1 AND id = $2`,
    [organizationId, orderId],
  );
  const o = res.rows[0];
  if (!o) return null;
  const lines = await client.query<{
    product_id: string;
    name: string;
    unit: string;
    qty_milli: string;
    price_tiyin: string;
    total_tiyin: string;
    options:
      | {
          groupId: string;
          optionId: string;
          name: string;
          priceTiyin: string;
          productId: string | null;
        }[]
      | null;
    id: string;
    ordered_qty_milli: string | null;
    weighed_at_ms: string | null;
  }>(
    `SELECT id, product_id, name, unit, qty_milli, price_tiyin, total_tiyin, options,
            ordered_qty_milli, weighed_at_ms FROM cloud_shop_order_lines
      WHERE organization_id = $1 AND order_id = $2 ORDER BY created_at_ms, id`,
    [organizationId, orderId],
  );
  return {
    id: o.id,
    orderNo: o.order_no,
    customerName: o.customer_name,
    customerPhone: o.customer_phone,
    fulfilment: o.fulfilment,
    address: o.address,
    note: o.note,
    status: o.status,
    totalTiyin: BigInt(o.total_tiyin),
    channel: o.channel,
    deliveryFeeTiyin: BigInt(o.delivery_fee_tiyin),
    deliveryZone: o.delivery_zone,
    paymentMethod: o.payment_method,
    courierName: o.courier_name,
    courierPhone: o.courier_phone,
    courierAssignedBy: o.courier_assigned_by,
    pickedUpAtMs: o.picked_up_at_ms === null ? null : BigInt(o.picked_up_at_ms),
    deliveredAtMs: o.delivered_at_ms === null ? null : BigInt(o.delivered_at_ms),
    cashCollectedTiyin: o.cash_collected_tiyin === null ? null : BigInt(o.cash_collected_tiyin),
    minAge: o.min_age,
    b2bCompany: o.b2b_company,
    createdAtMs: BigInt(o.created_at_ms),
    updatedAtMs: BigInt(o.updated_at_ms),
    lines: lines.rows.map((l) => ({
      productId: l.product_id,
      name: l.name,
      unit: l.unit,
      qtyMilli: BigInt(l.qty_milli),
      priceTiyin: BigInt(l.price_tiyin),
      totalTiyin: BigInt(l.total_tiyin),
      options: (l.options ?? []).map((o) => ({ ...o, priceTiyin: BigInt(o.priceTiyin) })),
      id: l.id,
      orderedQtyMilli: l.ordered_qty_milli === null ? null : BigInt(l.ordered_qty_milli),
      weighedAtMs: l.weighed_at_ms === null ? null : BigInt(l.weighed_at_ms),
    })),
  };
}
