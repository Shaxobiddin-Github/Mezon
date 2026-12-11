import { createHash, randomBytes } from 'node:crypto';
import {
  type AdminShopProductDto,
  PlaceShopOrderRequestSchema,
  type PublicShopResponseDto,
  SaveAdminShopRequestSchema,
  SetShopOrderStatusRequestSchema,
  SetShopOrderCourierRequestSchema,
  PostShopCourierEventsRequestSchema,
  ShopProductMenuSchema,
  WeighShopOrderRequestSchema,
  CreateCabinetShopOrderRequestSchema,
  SetShopProductsRequestSchema,
  ShopOrderStatusSchema,
  type ShopOrderDto,
} from '@mezon/contracts';
import type {
  CloudB2bStore,
  CloudPermitStore,
  CloudBusinessStore,
  CloudShopStore,
  CloudTelegramStore,
  ShopOrderRow,
  ShopProductMenuRow,
  ShopSettings,
} from '@mezon/db-cloud';
import { b2bUnitPrice, creditLeft, inServedHours, tashkentMinuteOfDay } from '@mezon/db-cloud';
import { DomainError, type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { TelegramClient } from '@mezon/drivers';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SettingsService } from './settings/settings-service.js';
import { SHOP_SETTINGS } from './shop-settings.js';
import { LICENCE_SETTINGS } from './licence-settings.js';
import { B2B_SETTINGS } from './b2b-settings.js';

const SetOptionAvailableSchema = z.strictObject({ available: z.boolean() });

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

const ERROR_STATUS: Partial<Record<string, number>> = {
  ORDER_BELOW_MINIMUM: 400,
  QTY_RULE_VIOLATION: 400,
  AGE_CONFIRMATION_REQUIRED: 400,
  DELIVERY_NOT_ALLOWED: 400,
  NOT_SERVED_NOW: 400,
  OPTIONS_INVALID: 400,
  OPTION_NOT_AVAILABLE: 409,
  SHOP_CLOSED: 400,
  WEIGHT_OVER_LIMIT: 409,
  LICENCE_REQUIRED: 400,
  CREDIT_LIMIT_EXCEEDED: 409,
  VALIDATION_ERROR: 400,
  INVALID_UNIT_QUANTITY: 400,
  INSUFFICIENT_STOCK: 409,
  ORDER_NOT_FOUND: 404,
  ORDER_INVALID_TRANSITION: 409,
  STORE_NOT_FOUND: 404,
};

export function toShopOrderDto(o: ShopOrderRow): ShopOrderDto {
  return {
    id: o.id,
    orderNo: o.orderNo,
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    fulfilment: o.fulfilment,
    address: o.address,
    note: o.note,
    status: o.status,
    total: o.totalTiyin.toString(),
    channel: o.channel,
    deliveryFee: o.deliveryFeeTiyin.toString(),
    deliveryZone: o.deliveryZone,
    paymentMethod: o.paymentMethod,
    courierName: o.courierName,
    courierPhone: o.courierPhone,
    pickedUpAtMs: o.pickedUpAtMs === null ? null : o.pickedUpAtMs.toString(),
    deliveredAtMs: o.deliveredAtMs === null ? null : o.deliveredAtMs.toString(),
    cashCollected: o.cashCollectedTiyin === null ? null : o.cashCollectedTiyin.toString(),
    minAge: o.minAge,
    b2bCompany: o.b2bCompany,
    createdAtMs: o.createdAtMs.toString(),
    updatedAtMs: o.updatedAtMs.toString(),
    lines: o.lines.map((l) => ({
      id: l.id,
      productId: l.productId,
      name: l.name,
      unit: l.unit,
      qty: l.qtyMilli.toString(),
      price: l.priceTiyin.toString(),
      total: l.totalTiyin.toString(),
      ...(l.weighedAtMs !== null
        ? { weighed: true, orderedQty: (l.orderedQtyMilli ?? l.qtyMilli).toString() }
        : {}),
      ...(l.options.length > 0
        ? {
            options: l.options.map((x) => ({
              name: x.name,
              price: x.priceTiyin.toString(),
              productId: x.productId,
            })),
          }
        : {}),
    })),
  };
}

/** A product's menu card as the shopper sees it (absent fields = no menu card). */
function menuFields(menu: ShopProductMenuRow | undefined, minute: number) {
  if (menu === undefined) return {};
  return {
    modifierGroups: menu.modifierGroups.map((g) => ({
      id: g.id,
      name: g.name,
      min: g.min,
      max: g.max,
      options: g.options.map((x) => ({
        id: x.id,
        name: x.name,
        price: x.price,
        available: x.available,
      })),
    })),
    availableFromMin: menu.availableFromMin,
    availableToMin: menu.availableToMin,
    availableNow: inServedHours(menu.availableFromMin, menu.availableToMin, minute),
  };
}

const settingsDto = (s: ShopSettings | null) =>
  s === null
    ? null
    : {
        slug: s.slug,
        title: s.title,
        phone: s.phone,
        address: s.address,
        about: s.about,
        isEnabled: s.isEnabled,
      };

function som(tiyin: bigint): string {
  return (tiyin / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Short Uzbek message for the owner's Telegram (no customer phone beyond what staff needs). */
export function formatNewOrderMessage(shopTitle: string, o: ShopOrderRow): string {
  const lines = o.lines
    .slice(0, 10)
    .map((l) => {
      const qty =
        l.unit === 'dona' || l.unit === 'qadoq'
          ? (l.qtyMilli / 1000n).toString()
          : (Number(l.qtyMilli) / 1000).toString();
      return `• ${l.name} — ${qty} ${l.unit}`;
    })
    .join('\n');
  return [
    `🛒 Yangi onlayn buyurtma #${String(o.orderNo)} — ${shopTitle}`,
    `${o.customerName}, ${o.customerPhone}`,
    o.fulfilment === 'delivery' ? `Yetkazib berish: ${o.address ?? ''}` : 'Olib ketadi',
    lines,
    ...(o.deliveryFeeTiyin > 0n ? [`Yetkazish: ${som(o.deliveryFeeTiyin)} soʻm`] : []),
    `Jami: ${som(o.totalTiyin)} soʻm · ${PAYMENT_LABEL[o.paymentMethod]}`,
  ].join('\n');
}

const PAYMENT_LABEL: Record<ShopOrderRow['paymentMethod'], string> = {
  cash: 'naqd',
  card: 'karta',
  transfer: 'oʻtkazma',
  credit: 'nasiya',
};

/**
 * V2 / F5 online shop:
 * - GET  /api/v1/public/shops/:slug                    shop window (no login; rate-limited)
 * - POST /api/v1/public/shops/:slug/orders             a shopper's order (prices from the server)
 * - GET  /api/v1/public/shops/:slug/orders/:id?t=...   order status, only with its token
 * - GET/PUT /api/v1/admin/shop, GET/PUT /api/v1/admin/shop/products,
 *   GET /api/v1/admin/shop/orders, POST /api/v1/admin/shop/orders/:id/status   (owner / manager)
 * A new order is announced to the owner's Telegram when the bot is configured; a failed message
 * never fails the order.
 */
export function registerShopRoutes(
  app: FastifyInstance,
  o: {
    readonly store: CloudShopStore;
    readonly telegramStore: CloudTelegramStore;
    readonly telegramClient: TelegramClient | null;
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly clock: { nowMs(): UnixMs };
    /** Merchant rules (fulfilment modes, minimum order); defaults apply without it. */
    readonly settings?: SettingsService;
    readonly business?: CloudBusinessStore;
    /** A branch without a kassa: take an order's goods out of stock (or put them back). */
    readonly orderStock?: (p: {
      readonly organizationId: UuidV7;
      readonly cloudUserId: UuidV7;
      readonly storeId: UuidV7;
      readonly orderId: UuidV7;
      readonly taken: boolean;
      readonly lines: readonly { readonly productId: UuidV7; readonly qtyMilli: bigint }[];
    }) => Promise<number>;
    /** The hub's device token check (kassa routes); answers 401/403 itself and returns null. */
    readonly requireDevice?: (
      req: FastifyRequest,
      reply: FastifyReply,
    ) => Promise<{ readonly organizationId: UuidV7; readonly storeId: UuidV7 } | null>;
    /** Stage 7: whether the shop takes bookings online (the page shows the link). */
    /** Stage 8: the merchant's trade permits (licensed goods are sold online only with one). */
    readonly permits?: CloudPermitStore;
    /** Stage 9: approved wholesale buyers (personal link → wholesale prices, credit). */
    readonly b2b?: CloudB2bStore;
    readonly bookingAvailable?: (shop: {
      readonly organizationId: UuidV7;
      readonly storeId: string;
      readonly shopId: string;
    }) => Promise<boolean>;
  },
): void {
  /** The shop's rules in force: the branch's own value, else the organization's, else default. */
  const shopRules = async (shop: { organizationId: UuidV7; storeId: string }) => {
    if (o.settings === undefined) {
      return {
        fulfilmentModes: SHOP_SETTINGS.fulfilmentModes.defaultValue,
        minOrderTotalTiyin: BigInt(SHOP_SETTINGS.minOrderTotalTiyin.defaultValue),
        ageConfirmationRequired: SHOP_SETTINGS.ageConfirmationRequired.defaultValue,
        prescriptionOnline: SHOP_SETTINGS.prescriptionOnline.defaultValue,
        deliveryFeeTiyin: BigInt(SHOP_SETTINGS.deliveryFeeTiyin.defaultValue),
        deliveryFreeFromTiyin: BigInt(SHOP_SETTINGS.deliveryFreeFromTiyin.defaultValue),
        deliveryZones: SHOP_SETTINGS.deliveryZones.defaultValue,
        paymentMethods: SHOP_SETTINGS.paymentMethods.defaultValue,
        licence: undefined,
      };
    }
    let regionId: string | null = null;
    if (o.business !== undefined) {
      try {
        const branch = await o.business.getBranch(shop.organizationId, parseUuidV7(shop.storeId));
        regionId = branch?.regionId ?? null;
      } catch {
        regionId = null;
      }
    }
    const ctx = { organizationId: shop.organizationId, storeId: shop.storeId, regionId };
    const s = o.settings;
    const [
      fulfilmentModes,
      minTotal,
      ageConfirmationRequired,
      prescriptionOnline,
      deliveryFee,
      deliveryFreeFrom,
      deliveryZones,
      paymentMethods,
      onlineKinds,
      deliveryKinds,
      permitRequired,
    ] = await Promise.all([
      s.get(SHOP_SETTINGS.fulfilmentModes, ctx),
      s.get(SHOP_SETTINGS.minOrderTotalTiyin, ctx),
      s.get(SHOP_SETTINGS.ageConfirmationRequired, ctx),
      s.get(SHOP_SETTINGS.prescriptionOnline, ctx),
      s.get(SHOP_SETTINGS.deliveryFeeTiyin, ctx),
      s.get(SHOP_SETTINGS.deliveryFreeFromTiyin, ctx),
      s.get(SHOP_SETTINGS.deliveryZones, ctx),
      s.get(SHOP_SETTINGS.paymentMethods, ctx),
      s.get(LICENCE_SETTINGS.onlineKinds, ctx),
      s.get(LICENCE_SETTINGS.deliveryKinds, ctx),
      s.get(LICENCE_SETTINGS.permitRequired, ctx),
    ]);
    // Stage 8: a licensed kind is sold online where the platform allows it, and (when required)
    // only while the merchant has a permit of that kind in force for this branch.
    const inForce =
      permitRequired && o.permits
        ? await o.permits.kindsInForce(shop.organizationId, shop.storeId, o.clock.nowMs())
        : null;
    const sellableKinds = onlineKinds.filter((k) =>
      permitRequired ? (inForce?.has(k) ?? false) : true,
    );
    return {
      fulfilmentModes,
      minOrderTotalTiyin: BigInt(minTotal),
      ageConfirmationRequired,
      prescriptionOnline,
      deliveryFeeTiyin: BigInt(deliveryFee),
      deliveryFreeFromTiyin: BigInt(deliveryFreeFrom),
      deliveryZones,
      paymentMethods,
      licence: { sellableKinds, deliverableKinds: deliveryKinds },
    };
  };

  type ShopRules = Awaited<ReturnType<typeof shopRules>>;

  /** One shop setting in force for a branch (branch, else organization, else default). */
  const branchSetting = async <T>(
    def: { readonly defaultValue: T } & Parameters<SettingsService['get']>[0],
    shop: { organizationId: UuidV7; storeId: string },
  ): Promise<T> => {
    if (o.settings === undefined) return def.defaultValue;
    return (await o.settings.get(def, {
      organizationId: shop.organizationId,
      storeId: shop.storeId,
      regionId: null,
    })) as T;
  };

  /**
   * Stage 9: the wholesale buyer behind the `x-guzar-b2b` header (a personal link token), with
   * the rules in force for them; null for a retail shopper, an unknown link or B2B switched off.
   */
  const b2bOf = async (req: FastifyRequest, shop: { organizationId: UuidV7; storeId: string }) => {
    const raw = req.headers['x-guzar-b2b'];
    const token = typeof raw === 'string' ? raw : '';
    if (o.b2b === undefined || token.length < 16 || token.length > 100) return null;
    if (!(await branchSetting(B2B_SETTINGS.enabled, shop))) return null;
    const buyer = await o.b2b.findByToken(shop.organizationId, sha256(token), o.clock.nowMs());
    if (buyer === null) return null;
    const [creditOrders, blockOverdue, minOrder] = await Promise.all([
      branchSetting(B2B_SETTINGS.creditOrders, shop),
      branchSetting(B2B_SETTINGS.blockWhenOverdue, shop),
      branchSetting(B2B_SETTINGS.minOrderTiyin, shop),
    ]);
    const overdue = buyer.credit.overdueTiyin > 0n;
    const creditOk =
      creditOrders &&
      buyer.creditAllowed &&
      buyer.credit.limitTiyin !== null &&
      !(blockOverdue && overdue);
    return {
      buyer,
      creditOk,
      overdue,
      creditLeftTiyin: creditOk ? creditLeft(buyer.credit) : 0n,
      minOrderTiyin: BigInt(minOrder),
    };
  };
  type B2bContext = NonNullable<Awaited<ReturnType<typeof b2bOf>>>;
  const b2bOrder = (b: B2bContext | null) =>
    b === null
      ? {}
      : {
          b2b: {
            buyerId: b.buyer.id,
            customerId: b.buyer.customerId,
            discountBp: b.buyer.discountBp,
            creditLeftTiyin: b.creditLeftTiyin,
          },
        };

  /**
   * Delivery terms of an order: the zone's fee, free-from and minimum (or the shop-wide fee
   * without zones), and the minimum goods total in force. A string is the error code to answer.
   */
  const deliveryTerms = (
    rules: ShopRules,
    fulfilment: 'pickup' | 'delivery',
    zoneId: string | undefined,
  ):
    | {
        readonly delivery?: { feeTiyin: bigint; freeFromTiyin: bigint; zone: string | null };
        readonly minTotalTiyin: bigint;
      }
    | 'DELIVERY_ZONE_REQUIRED' => {
    if (fulfilment !== 'delivery') return { minTotalTiyin: rules.minOrderTotalTiyin };
    if (rules.deliveryZones.length === 0) {
      return {
        delivery: {
          feeTiyin: rules.deliveryFeeTiyin,
          freeFromTiyin: rules.deliveryFreeFromTiyin,
          zone: null,
        },
        minTotalTiyin: rules.minOrderTotalTiyin,
      };
    }
    const zone = rules.deliveryZones.find((z) => z.id === zoneId);
    if (zone === undefined) return 'DELIVERY_ZONE_REQUIRED';
    const zoneMin = BigInt(zone.minOrderTiyin);
    return {
      delivery: {
        feeTiyin: BigInt(zone.feeTiyin),
        freeFromTiyin:
          zone.freeFromTiyin > 0 ? BigInt(zone.freeFromTiyin) : rules.deliveryFreeFromTiyin,
        zone: zone.id,
      },
      minTotalTiyin: zoneMin > rules.minOrderTotalTiyin ? zoneMin : rules.minOrderTotalTiyin,
    };
  };
  /** The shop's opening hours in force for its branch. */
  const openingHours = async (shop: { organizationId: UuidV7; storeId: string }) => {
    const [from, to, acceptsWhenClosed] = await Promise.all([
      branchSetting(SHOP_SETTINGS.openFromMin, shop),
      branchSetting(SHOP_SETTINGS.openToMin, shop),
      branchSetting(SHOP_SETTINGS.closedAcceptsOrders, shop),
    ]);
    return { from, to, acceptsWhenClosed };
  };

  const orderLines = (
    raw: readonly { productId: string; qty: string; options?: readonly string[] | undefined }[],
  ): { productId: UuidV7; qtyMilli: bigint; options: readonly string[] }[] | null => {
    const out: { productId: UuidV7; qtyMilli: bigint; options: readonly string[] }[] = [];
    for (const l of raw) {
      const id = uuid(l.productId);
      const qty = BigInt(l.qty);
      if (id === null || qty <= 0n || qty > 1_000_000_000n) return null;
      out.push({ productId: id, qtyMilli: qty, options: l.options ?? [] });
    }
    return out;
  };

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof DomainError) {
      const status = ERROR_STATUS[err.code];
      if (status !== undefined) {
        return reply
          .code(status)
          .send({ error: err.code, code: err.code, message: err.message, details: err.details });
      }
    }
    throw err;
  };
  const ruleError = (
    reply: FastifyReply,
    code: 'DELIVERY_ZONE_REQUIRED' | 'PAYMENT_METHOD_NOT_OFFERED',
    rules: ShopRules,
  ) =>
    reply.code(400).send({
      error: code,
      code,
      message:
        code === 'DELIVERY_ZONE_REQUIRED'
          ? 'Choose one of the delivery zones'
          : 'This shop does not take this payment method',
      details:
        code === 'DELIVERY_ZONE_REQUIRED'
          ? { zones: rules.deliveryZones.map((z) => z.id) }
          : { offered: rules.paymentMethods },
    });
  const bad = (reply: FastifyReply, message = 'Validation Error') =>
    reply.code(400).send({ error: 'VALIDATION_ERROR', code: 'VALIDATION_ERROR', message });
  const uuid = (raw: string): UuidV7 | null => {
    try {
      return parseUuidV7(raw);
    } catch {
      return null;
    }
  };
  const publicLimit = { rateLimit: { max: 60, timeWindow: '1 minute' } };
  const orderLimit = { rateLimit: { max: 10, timeWindow: '10 minutes' } };

  app.get<{ Params: { slug: string } }>(
    '/api/v1/public/shops/:slug',
    { config: publicLimit },
    async (req, reply) => {
      const shop = await o.store.lookupSlug(req.params.slug.toLowerCase());
      if (shop === null)
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'SHOP_NOT_FOUND' });
      const settings = await o.store.getShop(shop.organizationId);
      if (settings === null)
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'SHOP_NOT_FOUND' });
      const rules = await shopRules(shop);
      const products = await o.store.listProducts(shop.organizationId, shop.storeId, true, {
        allowPrescription: rules.prescriptionOnline,
        licenceKinds: rules.licence?.sellableKinds ?? null,
      });
      const menus = await o.store.getMenus(shop.organizationId);
      const hours = await openingHours(shop);
      const b2b = await b2bOf(req, shop);
      const tiersForAll = await branchSetting(B2B_SETTINGS.tiersForAll, shop);
      const tiers =
        b2b !== null || tiersForAll
          ? await o.store.getPriceTiers(shop.organizationId)
          : new Map<string, { minQtyMilli: bigint; priceTiyin: bigint }[]>();
      const discountBp = b2b?.buyer.discountBp ?? 0;
      const minute = tashkentMinuteOfDay(o.clock.nowMs());
      const body: PublicShopResponseDto = {
        shop: {
          slug: settings.slug,
          title: settings.title,
          phone: settings.phone,
          address: settings.address,
          about: settings.about,
          fulfilmentModes: [...rules.fulfilmentModes],
          minOrderTotal: rules.minOrderTotalTiyin.toString(),
          ageConfirmationRequired: rules.ageConfirmationRequired,
          deliveryFee: rules.deliveryFeeTiyin.toString(),
          deliveryFreeFrom: rules.deliveryFreeFromTiyin.toString(),
          deliveryZones: rules.deliveryZones.map((z) => ({
            id: z.id,
            name: z.name,
            fee: String(z.feeTiyin),
            freeFrom: String(z.freeFromTiyin),
            minOrder: String(z.minOrderTiyin),
          })),
          paymentMethods: [...rules.paymentMethods],
          openFromMin: hours.from,
          openToMin: hours.to,
          openNow: inServedHours(hours.from, hours.to, minute),
          acceptsWhenClosed: hours.acceptsWhenClosed,
          bookingEnabled: o.bookingAvailable ? await o.bookingAvailable(shop) : false,
          ...(b2b !== null
            ? {
                b2b: {
                  companyName: b2b.buyer.companyName,
                  discountBp,
                  creditAllowed: b2b.creditOk,
                  creditLeft: b2b.creditLeftTiyin.toString(),
                  overdue: b2b.overdue,
                  minOrderTotal: b2b.minOrderTiyin.toString(),
                },
                paymentMethods: [
                  ...rules.paymentMethods,
                  ...(b2b.creditOk ? ['credit' as const] : []),
                ],
              }
            : {}),
        },
        products: products.map((p) => ({
          ...menuFields(menus.get(p.productId), minute),
          ...((tiers.get(p.productId) ?? []).length > 0
            ? {
                wholesaleTiers: (tiers.get(p.productId) ?? []).map((t) => ({
                  minQty: t.minQtyMilli.toString(),
                  price: b2bUnitPrice(p.priceTiyin, [t], t.minQtyMilli, discountBp).toString(),
                })),
              }
            : {}),
          id: p.productId,
          name: p.name,
          unit: p.unit,
          price: b2bUnitPrice(p.priceTiyin, [], 1000n, discountBp).toString(),
          category: p.categoryName,
          available: p.stockMilli === null || p.stockMilli > 0n,
          image:
            p.imageStamp !== null
              ? `/api/v1/public/shops/${settings.slug}/products/${p.productId}/image?v=${p.imageStamp}`
              : null,
          minAge: p.rules.minAge,
          qtyStep: p.rules.qtyStep?.toString() ?? null,
          minQty: p.rules.minQty?.toString() ?? null,
          approxWeight: p.rules.approxWeight,
          deliveryAllowed:
            p.rules.deliveryAllowed &&
            (p.rules.licenceKind === null ||
              rules.licence === undefined ||
              rules.licence.deliverableKinds.includes(p.rules.licenceKind)),
          prescriptionRequired: p.rules.prescriptionRequired,
        })),
      };
      // A B2B buyer's page has their own prices: never cached for others.
      void reply.header('vary', 'x-guzar-b2b');
      void reply.header('cache-control', b2b !== null ? 'private, no-store' : 'public, max-age=30');
      return body;
    },
  );

  // C21: product photo for the public shop page (only goods that are on sale there).
  app.get<{ Params: { slug: string; id: string } }>(
    '/api/v1/public/shops/:slug/products/:id/image',
    { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const shop = await o.store.lookupSlug(req.params.slug.toLowerCase());
      const id = uuid(req.params.id);
      if (shop === null || id === null) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'IMAGE_NOT_FOUND' });
      }
      const img = await o.store.getProductImage(shop.organizationId, id, true);
      if (img === null) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'IMAGE_NOT_FOUND' });
      }
      return reply
        .header('content-type', img.mime)
        .header('cache-control', 'public, max-age=86400, immutable')
        .header('x-content-type-options', 'nosniff')
        .send(Buffer.from(img.dataBase64, 'base64'));
    },
  );

  app.post<{ Params: { slug: string } }>(
    '/api/v1/public/shops/:slug/orders',
    { config: orderLimit },
    async (req, reply) => {
      const shop = await o.store.lookupSlug(req.params.slug.toLowerCase());
      if (shop === null)
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'SHOP_NOT_FOUND' });
      const body = PlaceShopOrderRequestSchema.safeParse(req.body);
      if (!body.success) return bad(reply);
      const d = body.data;
      const rules = await shopRules(shop);
      if (!rules.fulfilmentModes.includes(d.fulfilment)) {
        return reply.code(400).send({
          error: 'FULFILMENT_NOT_OFFERED',
          code: 'FULFILMENT_NOT_OFFERED',
          message: 'This shop does not offer this way of getting the order',
          details: { offered: rules.fulfilmentModes },
        });
      }
      if (d.fulfilment === 'delivery' && (d.address ?? '').length < 5) {
        return bad(reply, 'Address is required for delivery');
      }
      const terms = deliveryTerms(rules, d.fulfilment, d.deliveryZone);
      if (terms === 'DELIVERY_ZONE_REQUIRED') return ruleError(reply, terms, rules);
      const b2b = await b2bOf(req, shop);
      const paymentMethod = d.paymentMethod ?? rules.paymentMethods[0] ?? 'cash';
      const offered =
        paymentMethod === 'credit'
          ? b2b?.creditOk === true
          : (rules.paymentMethods as readonly string[]).includes(paymentMethod);
      if (!offered) {
        return ruleError(reply, 'PAYMENT_METHOD_NOT_OFFERED', rules);
      }
      const tiersForAll = await branchSetting(B2B_SETTINGS.tiersForAll, shop);
      const hours = await openingHours(shop);
      if (
        !hours.acceptsWhenClosed &&
        !inServedHours(hours.from, hours.to, tashkentMinuteOfDay(o.clock.nowMs()))
      ) {
        return reply.code(400).send({
          error: 'SHOP_CLOSED',
          code: 'SHOP_CLOSED',
          message: 'The shop is closed now',
          details: { openFromMin: hours.from, openToMin: hours.to },
        });
      }
      const lines = orderLines(d.lines);
      if (lines === null) return bad(reply);
      const accessToken = randomBytes(18).toString('base64url');
      let order: ShopOrderRow;
      try {
        order = await o.store.placeOrder({
          shop,
          customerName: d.customerName,
          customerPhone: d.customerPhone,
          fulfilment: d.fulfilment,
          address: d.fulfilment === 'delivery' ? (d.address ?? null) : null,
          note: d.note && d.note.length > 0 ? d.note : null,
          lines,
          accessTokenHash: sha256(accessToken),
          nowMs: o.clock.nowMs(),
          minTotalTiyin:
            b2b !== null && b2b.minOrderTiyin > terms.minTotalTiyin
              ? b2b.minOrderTiyin
              : terms.minTotalTiyin,
          ...(terms.delivery ? { delivery: terms.delivery } : {}),
          paymentMethod,
          ...b2bOrder(b2b),
          tiersForAll,
          ageConfirmed: d.ageConfirmed === true,
          requireAgeConfirmation: rules.ageConfirmationRequired,
          allowPrescription: rules.prescriptionOnline,
          ...(rules.licence ? { licence: rules.licence } : {}),
        });
      } catch (err) {
        return fail(reply, err);
      }
      void notifyStaff(shop.organizationId, order).catch((err: unknown) =>
        req.log.warn({ err, event: 'shop.order_notify_failed' }, 'Telegram notify failed'),
      );
      return reply.code(201).send({ order: toShopOrderDto(order), accessToken });
    },
  );

  app.get<{ Params: { slug: string; id: string }; Querystring: { t?: string } }>(
    '/api/v1/public/shops/:slug/orders/:id',
    { config: publicLimit },
    async (req, reply) => {
      const shop = await o.store.lookupSlug(req.params.slug.toLowerCase());
      const id = uuid(req.params.id);
      const token = req.query.t ?? '';
      if (shop === null || id === null || token.length < 16) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'ORDER_NOT_FOUND' });
      }
      const order = await o.store.getOrderForCustomer(shop, id, sha256(token));
      if (order === null)
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'ORDER_NOT_FOUND' });
      return { order: toShopOrderDto(order) };
    },
  );

  async function notifyStaff(orgId: UuidV7, order: ShopOrderRow): Promise<void> {
    if (o.telegramClient === null) return;
    const settings = await o.store.getShop(orgId);
    const text = formatNewOrderMessage(settings?.title ?? '', order);
    for (const target of await o.telegramStore.listStaffTargets(orgId)) {
      await o.telegramClient.sendMessage(target.chatId, text).catch(() => undefined);
    }
  }

  // ---- cabinet ----
  const pre = { preHandler: [o.requireAdminAuth] };

  /** A new courier link token; only its hash is stored. */
  const newCourierLink = (slug: string, orderId: string) => {
    const token = randomBytes(18).toString('base64url');
    return { hash: sha256(token), path: `/kuryer/${slug}/${orderId}?t=${token}` };
  };

  /** Moves the order's goods out of (or back into) a kassa-less branch's stock per the setting. */
  const syncOrderStock = async (req: FastifyRequest, order: ShopOrderRow) =>
    syncOrderStockAs(req, req.user!.org, req.user!.sub, order);
  const syncOrderStockAs = async (
    req: FastifyRequest,
    org: UuidV7,
    cloudUserId: UuidV7,
    order: ShopOrderRow,
  ) => {
    if (o.orderStock === undefined) return;
    const shop = await o.store.getShop(org);
    if (shop === null) return;
    let storeId: UuidV7;
    try {
      storeId = parseUuidV7(shop.storeId);
    } catch {
      return;
    }
    const deductOn =
      o.settings === undefined
        ? SHOP_SETTINGS.stockDeductOn.defaultValue
        : await o.settings.get(SHOP_SETTINGS.stockDeductOn, {
            organizationId: org,
            storeId,
            regionId: null,
          });
    const taken =
      order.status === 'cancelled' ? false : deductOn !== 'never' && order.status === deductOn;
    if (order.status !== 'cancelled' && !taken) return;
    try {
      const moved = await o.orderStock({
        organizationId: org,
        cloudUserId,
        storeId,
        orderId: parseUuidV7(order.id),
        taken,
        lines: order.lines.map((l) => ({
          productId: parseUuidV7(l.productId),
          qtyMilli: l.qtyMilli,
        })),
      });
      if (moved > 0) {
        req.log.info(
          { event: 'shop.order_stock', orderId: order.id, taken, moves: moved },
          'Order stock moved',
        );
      }
    } catch (err) {
      req.log.error({ err, event: 'shop.order_stock_failed', orderId: order.id }, 'Order stock');
    }
  };

  app.get('/api/v1/admin/shop', pre, async (req) => {
    return { shop: settingsDto(await o.store.getShop(req.user!.org)) };
  });

  app.put('/api/v1/admin/shop', pre, async (req, reply) => {
    const body = SaveAdminShopRequestSchema.safeParse(req.body);
    if (!body.success) return bad(reply);
    const d = body.data;
    const nz = (v: string | undefined) => (v && v.length > 0 ? v : null);
    try {
      const saved = await o.store.saveShop({
        organizationId: req.user!.org,
        slug: d.slug,
        title: d.title,
        phone: nz(d.phone),
        address: nz(d.address),
        about: nz(d.about),
        isEnabled: d.isEnabled,
        nowMs: o.clock.nowMs(),
      });
      return { shop: settingsDto(saved) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/v1/admin/shop/products', pre, async (req) => {
    const shop = await o.store.getShop(req.user!.org);
    const storeId = shop?.storeId ?? '00000000-0000-7000-8000-000000000000';
    const rows = await o.store.listProducts(req.user!.org, storeId, false);
    const items: AdminShopProductDto[] = rows.map((p) => ({
      productId: p.productId,
      name: p.name,
      unit: p.unit,
      price: p.priceTiyin.toString(),
      category: p.categoryName,
      stock: p.stockMilli === null ? null : p.stockMilli.toString(),
      isPublished: p.isPublished,
    }));
    return { items };
  });

  app.put('/api/v1/admin/shop/products', pre, async (req, reply) => {
    const body = SetShopProductsRequestSchema.safeParse(req.body);
    if (!body.success) return bad(reply);
    const ids: UuidV7[] = [];
    for (const raw of body.data.productIds) {
      const id = uuid(raw);
      if (id === null) return bad(reply);
      ids.push(id);
    }
    const changed = await o.store.setPublished({
      organizationId: req.user!.org,
      productIds: ids,
      isPublished: body.data.isPublished,
      nowMs: o.clock.nowMs(),
    });
    return { changed };
  });

  app.get<{ Querystring: { status?: string } }>(
    '/api/v1/admin/shop/orders',
    pre,
    async (req, reply) => {
      const raw = req.query.status ?? 'open';
      const parsed = ShopOrderStatusSchema.safeParse(raw);
      if (raw !== 'open' && raw !== 'all' && !parsed.success) return bad(reply);
      const status = raw === 'open' || raw === 'all' ? raw : (parsed.data ?? 'open');
      const orders = await o.store.listOrders(req.user!.org, status);
      return { orders: orders.map(toShopOrderDto) };
    },
  );

  // Staff enter an order taken by phone or at the counter (useful for a branch without a kassa):
  // priced like a shop order, no minimum, the staff check age and prescription themselves.
  app.post('/api/v1/admin/shop/orders', pre, async (req, reply) => {
    const body = CreateCabinetShopOrderRequestSchema.safeParse(req.body);
    if (!body.success) return bad(reply);
    const d = body.data;
    if (d.fulfilment === 'delivery' && (d.address ?? '').length < 5) {
      return bad(reply, 'Address is required for delivery');
    }
    const org = req.user!.org;
    const settings = await o.store.getShop(org);
    if (settings === null) {
      return reply.code(404).send({ error: 'NOT_FOUND', code: 'SHOP_NOT_FOUND' });
    }
    const rules = await shopRules({ organizationId: org, storeId: settings.storeId });
    const terms = deliveryTerms(rules, d.fulfilment, d.deliveryZone);
    if (terms === 'DELIVERY_ZONE_REQUIRED') return ruleError(reply, terms, rules);
    const paymentMethod = d.paymentMethod ?? rules.paymentMethods[0] ?? 'cash';
    const lines = orderLines(d.lines);
    if (lines === null) return bad(reply);
    try {
      const order = await o.store.placeOrder({
        shop: { organizationId: org, storeId: settings.storeId, shopId: settings.id },
        ...(terms.delivery ? { delivery: terms.delivery } : {}),
        paymentMethod,
        customerName: d.customerName,
        customerPhone: d.customerPhone,
        fulfilment: d.fulfilment,
        address: d.fulfilment === 'delivery' ? (d.address ?? null) : null,
        note: d.note && d.note.length > 0 ? d.note : null,
        lines,
        accessTokenHash: sha256(randomBytes(18).toString('base64url')),
        nowMs: o.clock.nowMs(),
        ageConfirmed: true,
        requireAgeConfirmation: false,
        allowPrescription: true,
        ignoreServedHours: true,
        channel: 'cabinet',
        ...(rules.licence ? { licence: rules.licence } : {}),
      });
      req.log.info(
        { event: 'shop.cabinet_order', orderId: order.id, userId: req.user!.sub },
        'Cabinet order entered',
      );
      return await reply.code(201).send({ order: toShopOrderDto(order) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // The merchant's own courier for an order: the customer sees the name and phone.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/shop/orders/:id/courier',
    pre,
    async (req, reply) => {
      const id = uuid(req.params.id);
      const body = SetShopOrderCourierRequestSchema.safeParse(req.body);
      if (id === null || !body.success) return bad(reply);
      const c = body.data.courier;
      const shop = await o.store.getShop(req.user!.org);
      if (shop === null) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'SHOP_NOT_FOUND' });
      }
      const link = c === null ? null : newCourierLink(shop.slug, id);
      try {
        const order = await o.store.setOrderCourier({
          organizationId: req.user!.org,
          orderId: id,
          courier: c === null ? null : { name: c.name, phone: c.phone ?? null },
          tokenHash: link?.hash ?? null,
          assignedBy: req.user!.sub,
          nowMs: o.clock.nowMs(),
        });
        return { order: toShopOrderDto(order), courierPath: link?.path ?? null };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/shop/orders/:id/status',
    pre,
    async (req, reply) => {
      const id = uuid(req.params.id);
      const body = SetShopOrderStatusRequestSchema.safeParse(req.body);
      if (id === null || !body.success) return bad(reply);
      try {
        const order = await o.store.setOrderStatus({
          organizationId: req.user!.org,
          orderId: id,
          status: body.data.status,
          nowMs: o.clock.nowMs(),
        });
        await syncOrderStock(req, order);
        return { order: toShopOrderDto(order) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // ---- stage 6: goods sold by measure are weighed before hand-over ----

  const weighLines = (raw: readonly { lineId: string; qty: string }[]) =>
    raw.map((l) => ({ lineId: l.lineId, qtyMilli: BigInt(l.qty) }));

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/shop/orders/:id/weights',
    pre,
    async (req, reply) => {
      const id = uuid(req.params.id);
      const body = WeighShopOrderRequestSchema.safeParse(req.body);
      if (id === null || !body.success) return bad(reply);
      const shop = await o.store.getShop(req.user!.org);
      if (shop === null) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'SHOP_NOT_FOUND' });
      }
      const maxOver = await branchSetting(SHOP_SETTINGS.weightMaxOverPercent, {
        organizationId: req.user!.org,
        storeId: shop.storeId,
      });
      try {
        const order = await o.store.weighOrderLines({
          organizationId: req.user!.org,
          orderId: id,
          weights: weighLines(body.data.lines),
          maxOverPercent: maxOver,
          allowOver: body.data.allowOver === true,
          nowMs: o.clock.nowMs(),
        });
        return { order: toShopOrderDto(order) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // ---- stage 5: menu cards (modifiers, served hours, preparation) and the kitchen stop list ----

  const menuDto = (m: ShopProductMenuRow) => ({
    productId: m.productId,
    modifierGroups: m.modifierGroups,
    availableFromMin: m.availableFromMin,
    availableToMin: m.availableToMin,
    prepMinutes: m.prepMinutes,
  });

  app.get('/api/v1/admin/shop/menus', pre, async (req) => {
    const menus = await o.store.getMenus(req.user!.org);
    return { menus: [...menus.values()].map(menuDto) };
  });

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/shop/products/:id/menu',
    pre,
    async (req, reply) => {
      const id = uuid(req.params.id);
      const body = ShopProductMenuSchema.safeParse(req.body);
      if (id === null || !body.success) return bad(reply);
      const m = body.data;
      for (const g of m.modifierGroups) {
        for (const x of g.options) {
          const price = BigInt(x.price);
          if (price < 0n || price > 100_000_000_000n) return bad(reply, 'Option price');
        }
      }
      const menu: ShopProductMenuRow = {
        productId: id,
        modifierGroups: m.modifierGroups.map((g) => ({
          ...g,
          options: g.options.map((x) => ({ ...x, productId: x.productId ?? null })),
        })),
        availableFromMin: m.availableFromMin,
        availableToMin: m.availableToMin,
        prepMinutes: m.prepMinutes,
      };
      await o.store.saveMenu({ organizationId: req.user!.org, menu, nowMs: o.clock.nowMs() });
      return { menu: menuDto(menu) };
    },
  );

  // The kitchen ran out of an option (or has it again): one tap, no full menu edit.
  app.put<{ Params: { id: string; optionId: string } }>(
    '/api/v1/admin/shop/products/:id/menu/options/:optionId',
    pre,
    async (req, reply) => {
      const id = uuid(req.params.id);
      const body = SetOptionAvailableSchema.safeParse(req.body);
      if (id === null || !body.success) return bad(reply);
      const cur = (await o.store.getMenus(req.user!.org, [id])).get(id);
      const found = cur?.modifierGroups.some((g) =>
        g.options.some((x) => x.id === req.params.optionId),
      );
      if (cur === undefined || found !== true) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'OPTION_NOT_FOUND' });
      }
      const menu: ShopProductMenuRow = {
        ...cur,
        modifierGroups: cur.modifierGroups.map((g) => ({
          ...g,
          options: g.options.map((x) =>
            x.id === req.params.optionId ? { ...x, available: body.data.available } : x,
          ),
        })),
      };
      await o.store.saveMenu({ organizationId: req.user!.org, menu, nowMs: o.clock.nowMs() });
      return { menu: menuDto(menu) };
    },
  );

  // ---- courier page (merchant's own courier, link with a token, no login) ----

  const courierOrder = async (slug: string, rawId: string, token: string | undefined) => {
    const shop = await o.store.lookupSlug(slug.toLowerCase());
    const id = uuid(rawId);
    if (shop === null || id === null || (token ?? '').length < 16) return null;
    const order = await o.store.getOrderForCourier(shop, id, sha256(token ?? ''));
    return order === null ? null : { shop, id, order };
  };

  const courierView = async (shop: { organizationId: UuidV7 }, id: UuidV7, order: ShopOrderRow) => {
    const settings = await o.store.getShop(shop.organizationId);
    const events = await o.store.listCourierEvents(shop.organizationId, id);
    const ageCheck =
      order.minAge !== null &&
      settings !== null &&
      (await branchSetting(LICENCE_SETTINGS.courierAgeCheck, {
        organizationId: shop.organizationId,
        storeId: settings.storeId,
      }));
    return {
      order: toShopOrderDto(order),
      shopTitle: settings?.title ?? '',
      shopPhone: settings?.phone ?? null,
      ageCheckRequired: ageCheck,
      events: events.map((e) => ({
        id: e.id,
        kind: e.kind,
        happenedAtMs: e.happenedAtMs.toString(),
        amount: e.amountTiyin === null ? null : e.amountTiyin.toString(),
        note: e.note,
      })),
    };
  };

  app.get<{ Params: { slug: string; id: string }; Querystring: { t?: string } }>(
    '/api/v1/public/shops/:slug/courier/:id',
    { config: publicLimit },
    async (req, reply) => {
      const found = await courierOrder(req.params.slug, req.params.id, req.query.t);
      if (found === null) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'ORDER_NOT_FOUND' });
      }
      return courierView(found.shop, found.id, found.order);
    },
  );

  // Steps the courier queued on the phone (possibly offline for hours): each stored once by its id.
  app.post<{ Params: { slug: string; id: string }; Querystring: { t?: string } }>(
    '/api/v1/public/shops/:slug/courier/:id/events',
    { config: publicLimit },
    async (req, reply) => {
      const found = await courierOrder(req.params.slug, req.params.id, req.query.t);
      if (found === null) {
        return reply.code(404).send({ error: 'NOT_FOUND', code: 'ORDER_NOT_FOUND' });
      }
      const body = PostShopCourierEventsRequestSchema.safeParse(req.body);
      if (!body.success) return bad(reply);
      const nowMs = o.clock.nowMs();
      const events = [];
      for (const e of body.data.events) {
        const id = uuid(e.id);
        const at = BigInt(e.happenedAtMs);
        const amount = e.amount === undefined ? null : BigInt(e.amount);
        if (id === null || (amount !== null && amount > 100_000_000_000n)) return bad(reply);
        // A phone clock far in the future is clamped to the server's time.
        events.push({
          id,
          kind: e.kind,
          happenedAtMs: at > BigInt(nowMs) ? BigInt(nowMs) : at,
          amountTiyin: e.kind === 'cash_collected' ? amount : null,
          note: e.note && e.note.length > 0 ? e.note : null,
        });
      }
      const shop = found.shop;
      const [pickupMarksReady, deliveredClosesOrder] = await Promise.all([
        branchSetting(SHOP_SETTINGS.courierPickupMarksReady, shop),
        branchSetting(SHOP_SETTINGS.courierDeliveredClosesOrder, shop),
      ]);
      try {
        const before = found.order.status;
        const res = await o.store.recordCourierEvents({
          organizationId: shop.organizationId,
          orderId: found.id,
          events,
          effects: { pickupMarksReady, deliveredClosesOrder },
          nowMs,
        });
        // The cabinet user who gave the order to the courier is credited for its stock move.
        const by = res.order.courierAssignedBy === null ? null : uuid(res.order.courierAssignedBy);
        if (res.order.status !== before && by !== null) {
          await syncOrderStockAs(req, shop.organizationId, by, res.order);
        }
        req.log.info(
          { event: 'shop.courier_events', orderId: found.id, accepted: res.accepted },
          'Courier steps received',
        );
        return { ...(await courierView(shop, found.id, res.order)), accepted: res.accepted };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // ---- kassa (hub device token): the branch's own orders, even after an internet gap ----

  if (o.requireDevice !== undefined) {
    const requireDevice = o.requireDevice;

    app.get('/api/v1/devices/shop-orders', async (req, reply) => {
      const device = await requireDevice(req, reply);
      if (device === null) return reply;
      const branch = { organizationId: device.organizationId, storeId: device.storeId };
      const [enabled, pollSeconds, closedHours] = await Promise.all([
        branchSetting(SHOP_SETTINGS.kassaOrdersEnabled, branch),
        branchSetting(SHOP_SETTINGS.kassaPollSeconds, branch),
        branchSetting(SHOP_SETTINGS.kassaClosedVisibleHours, branch),
      ]);
      const nowMs = BigInt(o.clock.nowMs());
      const orders = enabled
        ? await o.store.listStoreOrders(
            device.organizationId,
            device.storeId,
            nowMs - BigInt(closedHours) * 3_600_000n,
          )
        : [];
      return {
        enabled,
        pollSeconds,
        orders: orders.map(toShopOrderDto),
        serverNowMs: nowMs.toString(),
      };
    });

    app.post<{ Params: { id: string } }>(
      '/api/v1/devices/shop-orders/:id/status',
      async (req, reply) => {
        const device = await requireDevice(req, reply);
        if (device === null) return reply;
        const id = uuid(req.params.id);
        const body = SetShopOrderStatusRequestSchema.safeParse(req.body);
        if (id === null || !body.success) return bad(reply);
        try {
          const order = await o.store.setOrderStatus({
            organizationId: device.organizationId,
            orderId: id,
            status: body.data.status,
            storeId: device.storeId,
            nowMs: o.clock.nowMs(),
          });
          req.log.info(
            { event: 'shop.kassa_status', orderId: id, status: order.status },
            'Kassa moved a shop order',
          );
          return { order: toShopOrderDto(order) };
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/devices/shop-orders/:id/courier',
      async (req, reply) => {
        const device = await requireDevice(req, reply);
        if (device === null) return reply;
        const id = uuid(req.params.id);
        const body = SetShopOrderCourierRequestSchema.safeParse(req.body);
        if (id === null || !body.success) return bad(reply);
        const settings = await o.store.getShop(device.organizationId);
        if (settings === null) {
          return reply.code(404).send({ error: 'NOT_FOUND', code: 'SHOP_NOT_FOUND' });
        }
        const c = body.data.courier;
        const link = c === null ? null : newCourierLink(settings.slug, id);
        try {
          const order = await o.store.setOrderCourier({
            organizationId: device.organizationId,
            orderId: id,
            courier: c === null ? null : { name: c.name, phone: c.phone ?? null },
            tokenHash: link?.hash ?? null,
            assignedBy: null,
            storeId: device.storeId,
            nowMs: o.clock.nowMs(),
          });
          return { order: toShopOrderDto(order), courierPath: link?.path ?? null };
        } catch (err) {
          return fail(reply, err);
        }
      },
    );

    app.post<{ Params: { id: string } }>(
      '/api/v1/devices/shop-orders/:id/weights',
      async (req, reply) => {
        const device = await requireDevice(req, reply);
        if (device === null) return reply;
        const id = uuid(req.params.id);
        const body = WeighShopOrderRequestSchema.safeParse(req.body);
        if (id === null || !body.success) return bad(reply);
        const maxOver = await branchSetting(SHOP_SETTINGS.weightMaxOverPercent, {
          organizationId: device.organizationId,
          storeId: device.storeId,
        });
        try {
          const order = await o.store.weighOrderLines({
            organizationId: device.organizationId,
            orderId: id,
            weights: weighLines(body.data.lines),
            maxOverPercent: maxOver,
            allowOver: body.data.allowOver === true,
            storeId: device.storeId,
            nowMs: o.clock.nowMs(),
          });
          return { order: toShopOrderDto(order) };
        } catch (err) {
          return fail(reply, err);
        }
      },
    );
  }
}
