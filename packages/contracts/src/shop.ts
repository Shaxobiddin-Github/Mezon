import { z } from 'zod';

/**
 * V2 / F5 online shop ("onlayn vitrina") wire contracts. Money is tiyin and quantity is
 * milli-units, both as decimal strings. The public projection never carries cost, stock
 * numbers, staff or customer data — only what a shopper may see.
 */
const DecimalString = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);

export const ShopSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{2,39}$/, 'Use 3-40 latin letters, digits or "-"');

export const ShopOrderStatusSchema = z.enum(['new', 'accepted', 'ready', 'done', 'cancelled']);
export type ShopOrderStatusDto = z.infer<typeof ShopOrderStatusSchema>;
export const ShopFulfilmentSchema = z.enum(['pickup', 'delivery']);
/** `credit`: only a B2B buyer with credit allowed (stage 9), on the kassa debt ledger. */
export const ShopPaymentMethodSchema = z.enum(['cash', 'card', 'transfer', 'credit']);

/** A delivery zone of the merchant's own couriers, as the shopper sees it (tiyin). */
export const PublicDeliveryZoneSchema = z.object({
  id: z.string(),
  name: z.string(),
  fee: DecimalString,
  freeFrom: DecimalString,
  minOrder: DecimalString,
});
export type PublicDeliveryZoneDto = z.infer<typeof PublicDeliveryZoneSchema>;

// ---- Stage 5: menu card of a product (modifiers, served hours, preparation time) ----

const MenuIdSchema = z.string().regex(/^[a-z0-9_-]{1,40}$/);

export const ShopModifierOptionSchema = z.strictObject({
  id: MenuIdSchema,
  name: z.string().trim().min(1).max(60),
  /** Extra price in tiyin ("0" = free). */
  price: DecimalString,
  /** A catalog product the kassa adds to the sale for this option (e.g. extra cheese). */
  productId: z.string().uuid().nullable().optional(),
  /** False = on the stop list right now (the kitchen ran out). */
  available: z.boolean().default(true),
});
export type ShopModifierOptionDto = z.infer<typeof ShopModifierOptionSchema>;

export const ShopModifierGroupSchema = z
  .strictObject({
    id: MenuIdSchema,
    name: z.string().trim().min(1).max(60),
    /** How many options the shopper must pick (0 = optional) and may pick at most. */
    min: z.number().int().min(0).max(20),
    max: z.number().int().min(1).max(20),
    options: z.array(ShopModifierOptionSchema).min(1).max(30),
  })
  .refine((g) => g.min <= g.max, 'min must not exceed max');
export type ShopModifierGroupDto = z.infer<typeof ShopModifierGroupSchema>;

const MinuteOfDay = z.number().int().min(0).max(1440);

export const ShopProductMenuSchema = z
  .strictObject({
    modifierGroups: z.array(ShopModifierGroupSchema).max(10),
    /** Served from/to, minutes after midnight (Tashkent). Both null = all day; from > to = over midnight. */
    availableFromMin: MinuteOfDay.max(1439).nullable(),
    availableToMin: MinuteOfDay.nullable(),
    /** Minutes the kitchen needs (the kitchen screen counts down). */
    prepMinutes: z.number().int().min(0).max(1440).nullable(),
  })
  .refine(
    (m) => (m.availableFromMin === null) === (m.availableToMin === null),
    'Give both hours or none',
  )
  .refine((m) => {
    const ids = m.modifierGroups.flatMap((g) => g.options.map((o) => o.id));
    return new Set(ids).size === ids.length;
  }, 'Option ids must be unique within the product')
  .refine(
    (m) => new Set(m.modifierGroups.map((g) => g.id)).size === m.modifierGroups.length,
    'Group ids must be unique',
  );
export type ShopProductMenuDto = z.infer<typeof ShopProductMenuSchema>;

export const ShopMenusResponseSchema = z.object({
  menus: z.array(ShopProductMenuSchema.and(z.object({ productId: z.string() }))),
});

export const PublicShopProductSchema = z.object({
  /** Stage 9: wholesale tiers (unit price from a quantity), for B2B buyers or everyone. */
  wholesaleTiers: z.array(z.object({ minQty: DecimalString, price: DecimalString })).optional(),
  id: z.string(),
  name: z.string(),
  unit: z.string(),
  price: DecimalString,
  category: z.string().nullable(),
  available: z.boolean(),
  /** C21: photo URL path (relative to the API origin), null when the product has no photo. */
  image: z.string().nullable().optional(),
  /** Sale rules: age limit (e.g. 18), quantity step and minimum in milli-units, weighed at
   * hand-over (price is an estimate), pickup only, prescription goods. Absent = no restriction. */
  minAge: z.number().int().nullable().optional(),
  qtyStep: DecimalString.nullable().optional(),
  minQty: DecimalString.nullable().optional(),
  approxWeight: z.boolean().optional(),
  deliveryAllowed: z.boolean().optional(),
  prescriptionRequired: z.boolean().optional(),
  /** Stage 5: modifier groups to choose from (the option's price is added). */
  modifierGroups: z.array(ShopModifierGroupSchema).optional(),
  /** Served hours (minutes after midnight, Tashkent); outside them it cannot be ordered now. */
  availableFromMin: z.number().int().nullable().optional(),
  availableToMin: z.number().int().nullable().optional(),
  availableNow: z.boolean().optional(),
});
export type PublicShopProductDto = z.infer<typeof PublicShopProductSchema>;

export const PublicShopResponseSchema = z.object({
  shop: z.object({
    slug: z.string(),
    title: z.string(),
    phone: z.string().nullable(),
    address: z.string().nullable(),
    about: z.string().nullable(),
    /** How the shopper may get the order (merchant setting); both when absent. */
    fulfilmentModes: z.array(ShopFulfilmentSchema).min(1).optional(),
    /** Smallest order total in tiyin; "0" = no minimum. */
    minOrderTotal: DecimalString.optional(),
    /** Age-limited goods need the shopper's "I am old enough" tick (merchant setting). */
    ageConfirmationRequired: z.boolean().optional(),
    /** Delivery price without zones, and the goods total from which delivery is free ("0" = never). */
    deliveryFee: DecimalString.optional(),
    deliveryFreeFrom: DecimalString.optional(),
    /** The merchant's zones; when present the shopper picks one for delivery. */
    deliveryZones: z.array(PublicDeliveryZoneSchema).optional(),
    /** How the shopper may pay at hand-over. */
    paymentMethods: z.array(ShopPaymentMethodSchema).min(1).optional(),
    /** Opening hours (minutes after midnight, Tashkent) and whether it is open now. */
    openFromMin: z.number().int().optional(),
    openToMin: z.number().int().optional(),
    openNow: z.boolean().optional(),
    /** Closed now but the shop takes orders for later. */
    acceptsWhenClosed: z.boolean().optional(),
    /** Stage 7: the shop takes bookings online (the page shows the "Book" link). */
    bookingEnabled: z.boolean().optional(),
    /** Stage 9: present when the page is opened with a B2B buyer's link. */
    b2b: z
      .object({
        companyName: z.string(),
        discountBp: z.number().int(),
        creditAllowed: z.boolean(),
        /** Credit still free for online orders (tiyin). */
        creditLeft: DecimalString,
        /** Credit orders are blocked: debt past its due date. */
        overdue: z.boolean(),
        minOrderTotal: DecimalString,
      })
      .optional(),
  }),
  products: z.array(PublicShopProductSchema),
});
export type PublicShopResponseDto = z.infer<typeof PublicShopResponseSchema>;

/** Uzbek phone as the shopper types it; stored as digits with an optional leading "+". */
export const ShopPhoneSchema = z
  .string()
  .transform((v) => v.replace(/[\s()-]/g, ''))
  .pipe(z.string().regex(/^\+?[0-9]{9,15}$/, 'Phone number'));

export const PlaceShopOrderRequestSchema = z.strictObject({
  customerName: z.string().trim().min(2).max(80),
  customerPhone: ShopPhoneSchema,
  fulfilment: ShopFulfilmentSchema,
  address: z.string().trim().max(300).optional(),
  note: z.string().trim().max(500).optional(),
  lines: z
    .array(
      z.strictObject({
        productId: z.string().uuid(),
        qty: DecimalString,
        /** Chosen modifier option ids (stage 5). */
        options: z.array(MenuIdSchema).max(30).optional(),
      }),
    )
    .min(1)
    .max(50),
  /** The shopper ticked "I am old enough" (needed when the cart has age-limited goods). */
  ageConfirmed: z.boolean().optional(),
  /** Delivery zone id (required for delivery when the merchant has zones). */
  deliveryZone: z.string().max(40).optional(),
  paymentMethod: ShopPaymentMethodSchema.optional(),
});
export type PlaceShopOrderRequestDto = z.infer<typeof PlaceShopOrderRequestSchema>;

export const ShopOrderLineDtoSchema = z.object({
  /** Line id (to enter its weighed quantity). */
  id: z.string().optional(),
  productId: z.string(),
  name: z.string(),
  unit: z.string(),
  qty: DecimalString,
  price: DecimalString,
  total: DecimalString,
  /** Chosen modifiers (their prices are inside `price`). */
  options: z
    .array(z.object({ name: z.string(), price: DecimalString, productId: z.string().nullable() }))
    .optional(),
  /** Stage 6: what the shopper ordered, when `qty` is the weighed quantity. */
  orderedQty: DecimalString.nullable().optional(),
  weighed: z.boolean().optional(),
});

export const ShopOrderDtoSchema = z.object({
  id: z.string(),
  orderNo: z.number().int(),
  customerName: z.string(),
  customerPhone: z.string(),
  fulfilment: ShopFulfilmentSchema,
  address: z.string().nullable(),
  note: z.string().nullable(),
  status: ShopOrderStatusSchema,
  total: DecimalString,
  /** "online" (public shop) or "cabinet" (staff took it by phone). */
  channel: z.enum(['online', 'cabinet']).optional(),
  /** Delivery fee included in `total`. */
  deliveryFee: DecimalString.optional(),
  deliveryZone: z.string().nullable().optional(),
  paymentMethod: ShopPaymentMethodSchema.optional(),
  /** The merchant's own courier (shown to the customer once assigned). */
  courierName: z.string().nullable().optional(),
  courierPhone: z.string().nullable().optional(),
  /** When the courier took the goods and handed them over (courier's phone clock). */
  pickedUpAtMs: DecimalString.nullable().optional(),
  deliveredAtMs: DecimalString.nullable().optional(),
  /** Cash the courier says was collected, in tiyin. */
  cashCollected: DecimalString.nullable().optional(),
  /** Stage 8: the highest age limit among the goods (null = none). */
  minAge: z.number().int().nullable().optional(),
  /** Stage 9: the B2B buyer's company when a B2B buyer ordered. */
  b2bCompany: z.string().nullable().optional(),
  createdAtMs: DecimalString,
  updatedAtMs: DecimalString,
  lines: z.array(ShopOrderLineDtoSchema),
});
export type ShopOrderDto = z.infer<typeof ShopOrderDtoSchema>;

export const PlaceShopOrderResponseSchema = z.object({
  order: ShopOrderDtoSchema,
  /** Keep it to see the order status later (shown only with this token). */
  accessToken: z.string(),
});
export type PlaceShopOrderResponseDto = z.infer<typeof PlaceShopOrderResponseSchema>;

export const PublicShopOrderResponseSchema = z.object({ order: ShopOrderDtoSchema });

// ---- Cabinet (owner / manager) ----

export const AdminShopSettingsSchema = z.object({
  slug: z.string(),
  title: z.string(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  about: z.string().nullable(),
  isEnabled: z.boolean(),
});
export type AdminShopSettingsDto = z.infer<typeof AdminShopSettingsSchema>;

export const AdminShopResponseSchema = z.object({ shop: AdminShopSettingsSchema.nullable() });

export const SaveAdminShopRequestSchema = z.strictObject({
  slug: ShopSlugSchema,
  title: z.string().trim().min(1).max(80),
  phone: z.string().trim().max(30).optional(),
  address: z.string().trim().max(300).optional(),
  about: z.string().trim().max(500).optional(),
  isEnabled: z.boolean(),
});
export type SaveAdminShopRequestDto = z.infer<typeof SaveAdminShopRequestSchema>;

export const AdminShopProductSchema = z.object({
  productId: z.string(),
  name: z.string(),
  unit: z.string(),
  price: DecimalString,
  category: z.string().nullable(),
  /** Milli-units at the shop's store; null = unlimited (service). Signed. */
  stock: z.string().nullable(),
  isPublished: z.boolean(),
  /** C21: photo URL path for the cabinet list, null when none. */
  image: z.string().nullable().optional(),
});
export type AdminShopProductDto = z.infer<typeof AdminShopProductSchema>;

export const AdminShopProductsResponseSchema = z.object({ items: z.array(AdminShopProductSchema) });

export const SetShopProductsRequestSchema = z.strictObject({
  productIds: z.array(z.string().uuid()).min(1).max(500),
  isPublished: z.boolean(),
});

export const AdminShopOrdersResponseSchema = z.object({ orders: z.array(ShopOrderDtoSchema) });

/** Staff enter an order taken by phone or in person (a branch without a kassa). */
export const CreateCabinetShopOrderRequestSchema = z.strictObject({
  customerName: z.string().trim().min(2).max(80),
  customerPhone: ShopPhoneSchema,
  fulfilment: ShopFulfilmentSchema,
  address: z.string().trim().max(300).optional(),
  note: z.string().trim().max(500).optional(),
  lines: z
    .array(
      z.strictObject({
        productId: z.string().uuid(),
        qty: DecimalString,
        /** Chosen modifier option ids (stage 5). */
        options: z.array(MenuIdSchema).max(30).optional(),
      }),
    )
    .min(1)
    .max(50),
  deliveryZone: z.string().max(40).optional(),
  paymentMethod: ShopPaymentMethodSchema.optional(),
});
export type CreateCabinetShopOrderRequestDto = z.infer<typeof CreateCabinetShopOrderRequestSchema>;

/** The merchant's own courier for an order; null clears it. */
export const SetShopOrderCourierRequestSchema = z.strictObject({
  courier: z
    .strictObject({
      name: z.string().trim().min(2).max(80),
      phone: ShopPhoneSchema.nullable().optional(),
    })
    .nullable(),
});
export type SetShopOrderCourierRequestDto = z.infer<typeof SetShopOrderCourierRequestSchema>;

export const SetShopOrderStatusRequestSchema = z.strictObject({ status: ShopOrderStatusSchema });

/**
 * After a courier is set: the courier page path with its token (shown once; open it on the
 * courier's phone). Null when the courier was cleared. Prepend the site origin.
 */
export const SetShopOrderCourierResponseSchema = z.object({
  order: ShopOrderDtoSchema,
  courierPath: z.string().nullable(),
});
export type SetShopOrderCourierResponseDto = z.infer<typeof SetShopOrderCourierResponseSchema>;

// ---- Courier page (merchant's own courier, opened by link, works offline) ----

export const ShopCourierEventKindSchema = z.enum([
  'picked_up',
  'delivered',
  'failed',
  'cash_collected',
  /** Stage 8: the courier checked the customer's document for age-limited goods. */
  'age_checked',
]);
export type ShopCourierEventKindDto = z.infer<typeof ShopCourierEventKindSchema>;

/** One courier step. The id is made on the phone, so a step queued offline is stored once. */
export const ShopCourierEventSchema = z.strictObject({
  id: z.string().uuid(),
  kind: ShopCourierEventKindSchema,
  happenedAtMs: DecimalString,
  /** Tiyin, for cash_collected. */
  amount: DecimalString.optional(),
  note: z.string().trim().max(300).optional(),
});
export type ShopCourierEventDto = z.infer<typeof ShopCourierEventSchema>;

export const PostShopCourierEventsRequestSchema = z.strictObject({
  events: z.array(ShopCourierEventSchema).min(1).max(50),
});
export type PostShopCourierEventsRequestDto = z.infer<typeof PostShopCourierEventsRequestSchema>;

export const ShopCourierOrderResponseSchema = z.object({
  order: ShopOrderDtoSchema,
  shopTitle: z.string(),
  shopPhone: z.string().nullable(),
  /** Stage 8: the courier must confirm the document check before handing age-limited goods. */
  ageCheckRequired: z.boolean().optional(),
  /** Steps the server already has, oldest first. */
  events: z.array(
    z.object({
      id: z.string(),
      kind: ShopCourierEventKindSchema,
      happenedAtMs: DecimalString,
      amount: DecimalString.nullable(),
      note: z.string().nullable(),
    }),
  ),
});
export type ShopCourierOrderResponseDto = z.infer<typeof ShopCourierOrderResponseSchema>;

// ---- Kassa (hub device) ----

/** The branch's shop orders for its kassa: open ones plus those closed lately. */
export const DeviceShopOrdersResponseSchema = z.object({
  /** False: the merchant turned off orders at the kassa (setting). */
  enabled: z.boolean(),
  /** How often the kassa should ask again, in seconds (setting). */
  pollSeconds: z.number().int().min(5).max(600),
  orders: z.array(ShopOrderDtoSchema),
  serverNowMs: DecimalString,
});
export type DeviceShopOrdersResponseDto = z.infer<typeof DeviceShopOrdersResponseSchema>;

/** The hub's answer to the kassa screen: the last list, the cashier's queued and refused steps. */
export const HubShopOrdersViewSchema = z.object({
  state: z.enum(['ok', 'unpaired', 'off']),
  online: z.boolean(),
  fetchedAtMs: DecimalString.nullable(),
  orders: z.array(
    ShopOrderDtoSchema.extend({ pending: z.boolean(), courierLink: z.string().nullable() }),
  ),
  pendingSteps: z.number().int().min(0),
  dropped: z.array(
    z.object({
      step: z.object({
        orderId: z.string(),
        kind: z.enum(['status', 'courier', 'weights']),
        status: ShopOrderStatusSchema.optional(),
      }),
      code: z.string(),
      atMs: DecimalString,
    }),
  ),
});
export type HubShopOrdersViewDto = z.infer<typeof HubShopOrdersViewSchema>;
export type HubShopOrderDto = HubShopOrdersViewDto['orders'][number];

/** Stage 6: the weighed quantities of an order's goods sold by measure. */
export const WeighShopOrderRequestSchema = z.strictObject({
  lines: z
    .array(z.strictObject({ lineId: z.string().uuid(), qty: DecimalString }))
    .min(1)
    .max(50),
  /** Staff asked the customer and they agreed to more than the allowed overweight. */
  allowOver: z.boolean().optional(),
});
export type WeighShopOrderRequestDto = z.infer<typeof WeighShopOrderRequestSchema>;
