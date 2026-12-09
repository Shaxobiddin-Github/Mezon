import { z } from 'zod';
import { localMoment } from '../business/hours.js';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Yetkazish narxi';
/** A fee change reaches merchants and drivers this long before it takes effect. */
const FEE_NOTICE_DAYS = 14;

const feeTiyin = z.number().int().min(0).max(1_000_000_000);

const TierSchema = z.strictObject({
  /** The tier covers distances up to and including this many metres. */
  upToM: z.number().int().min(100).max(1_000_000),
  feeTiyin,
});
export type DeliveryTier = z.infer<typeof TierSchema>;

const TiersSchema = z
  .array(TierSchema)
  .min(1)
  .max(20)
  .refine((tiers) => tiers.every((t, i) => i === 0 || t.upToM > (tiers[i - 1]?.upToM ?? 0)), {
    message: 'Tiers must go from the nearest to the farthest',
  });

const anyOr = z.string().min(1).max(40);

/** How one tariff turns a distance into a base fee (specification 11.1). */
const TariffMethodSchema = z.discriminatedUnion('type', [
  /** One price whatever the distance: a small area inside a town. */
  z.strictObject({ type: z.literal('fixed'), feeTiyin }),
  /** Distance tiers, as in the town table of 5.1. */
  z.strictObject({ type: z.literal('tiers'), tiers: TiersSchema }),
  /** A start price plus a rate for every kilometre past the included distance. */
  z.strictObject({
    type: z.literal('base_per_km'),
    baseTiyin: feeTiyin,
    perKmTiyin: feeTiyin,
    includedM: z.number().int().min(0).max(1_000_000).default(0),
  }),
  /** No table: a dispatcher or the driver names the price and the customer confirms it. */
  z.strictObject({ type: z.literal('negotiated') }),
]);
export type DeliveryTariffMethod = z.infer<typeof TariffMethodSchema>;

const TariffSchema = z
  .strictObject({
    /** Order kind the tariff is for (`goods`, `food`, `parcel`, ...); `*` is any kind. */
    serviceKind: anyOr.default('*'),
    /** Courier transport (`foot`, `bike`, `car`, ...); `*` is any transport. */
    vehicleKind: anyOr.default('*'),
    /** The tariff works from this moment on; an older order keeps the price it was given. */
    effectiveFromMs: z.number().int().min(0).default(0),
    method: TariffMethodSchema,
    /** The delivery never costs less than this, surcharges included. */
    minTiyin: feeTiyin.optional(),
    /** The delivery never costs more than this, surcharges included. */
    maxTiyin: feeTiyin.optional(),
  })
  .refine((t) => t.minTiyin === undefined || t.maxTiyin === undefined || t.minTiyin <= t.maxTiyin, {
    message: 'The lowest price cannot be above the highest',
  });
export type DeliveryTariff = z.infer<typeof TariffSchema>;

const minuteOfDay = z.number().int().min(0).max(1439);

/**
 * Delivery fee rules (specification 5.1). The numbers are the proposal to be checked with the
 * pilot's drivers and shops, so every one of them is a setting; a region or one merchant may
 * have its own table.
 */
export const DELIVERY_PRICING_SETTINGS = {
  tiers: defineSetting({
    key: 'delivery.pricing.tiers',
    group: GROUP,
    title: "Masofa pog'onalari va haq (metr, tiyin)",
    schema: TiersSchema,
    defaultValue: [
      { upToM: 2000, feeTiyin: 700_000 },
      { upToM: 4000, feeTiyin: 1_000_000 },
      { upToM: 7000, feeTiyin: 1_400_000 },
      { upToM: 12_000, feeTiyin: 2_000_000 },
    ],
    scopes: ['region', 'organization'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  tariffs: defineSetting({
    key: 'delivery.pricing.tariffs',
    group: GROUP,
    title:
      "Tariflar: xizmat turi, transport, kuchga kirish vaqti va hisoblash usuli (bo'sh bo'lsa masofa pog'onalari ishlaydi)",
    schema: z.array(TariffSchema).max(100),
    defaultValue: [],
    scopes: ['region', 'organization'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  roundDownM: defineSetting({
    key: 'delivery.pricing.round_down_m',
    group: GROUP,
    title: 'Masofa shu qadamgacha pastga yaxlitlanadi (metr)',
    schema: z.number().int().min(1).max(1000),
    defaultValue: 100,
    scopes: ['region'],
  }),
  roadFactorPermille: defineSetting({
    key: 'delivery.pricing.road_factor_permille',
    group: GROUP,
    title: "Yo'l masofasi noma'lum bo'lsa: to'g'ri chiziq ko'paytmasi (1300 = 1,3)",
    schema: z.number().int().min(1000).max(3000),
    defaultValue: 1300,
    scopes: ['region'],
  }),
  heavyThresholdG: defineSetting({
    key: 'delivery.pricing.heavy.threshold_g',
    group: GROUP,
    title: "Og'ir yuk chegarasi (gramm)",
    schema: z.number().int().min(1).max(10_000_000),
    defaultValue: 15_000,
    scopes: ['region'],
  }),
  heavySurchargeTiyin: defineSetting({
    key: 'delivery.pricing.heavy.surcharge_tiyin',
    group: GROUP,
    title: "Og'ir yuk ustamasi (tiyin)",
    schema: feeTiyin,
    defaultValue: 500_000,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  errandSurchargeTiyin: defineSetting({
    key: 'delivery.pricing.errand.surcharge_tiyin',
    group: GROUP,
    title: '"Borib olib kel" ustamasi (tiyin, haydovchiga)',
    schema: feeTiyin,
    defaultValue: 500_000,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  operatorSurchargeTiyin: defineSetting({
    key: 'delivery.pricing.operator.surcharge_tiyin',
    group: GROUP,
    title: 'Operator kiritgan buyurtma ustamasi (tiyin, platformaga)',
    schema: feeTiyin,
    defaultValue: 100_000,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  floorSurchargeTiyin: defineSetting({
    key: 'delivery.pricing.floor.surcharge_tiyin',
    group: GROUP,
    title: "Qavatga ko'tarish ustamasi, har bir pullik qavat uchun (tiyin, 0 = o'chiq)",
    schema: feeTiyin,
    defaultValue: 0,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  floorFreeFloors: defineSetting({
    key: 'delivery.pricing.floor.free_floors',
    group: GROUP,
    title: "Shu qavatgacha ko'tarish bepul",
    schema: z.number().int().min(0).max(100),
    defaultValue: 1,
    scopes: ['region'],
  }),
  urgentSurchargeTiyin: defineSetting({
    key: 'delivery.pricing.urgent.surcharge_tiyin',
    group: GROUP,
    title: "Shoshilinch buyurtma ustamasi (tiyin, 0 = o'chiq)",
    schema: feeTiyin,
    defaultValue: 0,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  nightSurchargeTiyin: defineSetting({
    key: 'delivery.pricing.night.surcharge_tiyin',
    group: GROUP,
    title: "Tungi vaqt ustamasi (tiyin, 0 = o'chiq)",
    schema: feeTiyin,
    defaultValue: 0,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  nightFromMinute: defineSetting({
    key: 'delivery.pricing.night.from_minute',
    group: GROUP,
    title: 'Tungi vaqt boshlanishi (kun boshidan daqiqa, 1320 = 22:00)',
    schema: minuteOfDay,
    defaultValue: 1320,
    scopes: ['region'],
  }),
  nightToMinute: defineSetting({
    key: 'delivery.pricing.night.to_minute',
    group: GROUP,
    title: 'Tungi vaqt tugashi (kun boshidan daqiqa, 360 = 06:00)',
    schema: minuteOfDay,
    defaultValue: 360,
    scopes: ['region'],
  }),
  timezone: defineSetting({
    key: 'delivery.pricing.timezone',
    group: GROUP,
    title: 'Tungi vaqt qaysi mintaqa soati bilan hisoblanadi (IANA nomi)',
    schema: z
      .string()
      .min(1)
      .max(60)
      .refine(
        (tz) => {
          try {
            new Intl.DateTimeFormat('en-US', { timeZone: tz });
            return true;
          } catch {
            return false;
          }
        },
        { message: 'Unknown time zone' },
      ),
    defaultValue: 'Asia/Tashkent',
    scopes: ['region'],
  }),
} as const;

export function deliveryPricingSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(DELIVERY_PRICING_SETTINGS);
}

export interface DeliveryPricingRules {
  readonly tiers: readonly DeliveryTier[];
  readonly roundDownM: number;
  readonly roadFactorPermille: number;
  readonly heavyThresholdG: number;
  readonly heavySurchargeTiyin: number;
  readonly errandSurchargeTiyin: number;
  readonly operatorSurchargeTiyin: number;
  /** Tariffs by service kind and transport; without one that fits, `tiers` is the price table. */
  readonly tariffs?: readonly DeliveryTariff[];
  readonly floorSurchargeTiyin?: number;
  readonly floorFreeFloors?: number;
  readonly urgentSurchargeTiyin?: number;
  readonly nightSurchargeTiyin?: number;
  readonly nightFromMinute?: number;
  readonly nightToMinute?: number;
  readonly timezone?: string;
}

export async function loadDeliveryPricingRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<DeliveryPricingRules> {
  const s = DELIVERY_PRICING_SETTINGS;
  const [
    tiers,
    roundDownM,
    roadFactorPermille,
    heavyThresholdG,
    heavySurchargeTiyin,
    errandSurchargeTiyin,
    operatorSurchargeTiyin,
    tariffs,
    floorSurchargeTiyin,
    floorFreeFloors,
    urgentSurchargeTiyin,
    nightSurchargeTiyin,
    nightFromMinute,
    nightToMinute,
    timezone,
  ] = await Promise.all([
    settings.get(s.tiers, context),
    settings.get(s.roundDownM, context),
    settings.get(s.roadFactorPermille, context),
    settings.get(s.heavyThresholdG, context),
    settings.get(s.heavySurchargeTiyin, context),
    settings.get(s.errandSurchargeTiyin, context),
    settings.get(s.operatorSurchargeTiyin, context),
    settings.get(s.tariffs, context),
    settings.get(s.floorSurchargeTiyin, context),
    settings.get(s.floorFreeFloors, context),
    settings.get(s.urgentSurchargeTiyin, context),
    settings.get(s.nightSurchargeTiyin, context),
    settings.get(s.nightFromMinute, context),
    settings.get(s.nightToMinute, context),
    settings.get(s.timezone, context),
  ]);
  return {
    tiers,
    roundDownM,
    roadFactorPermille,
    heavyThresholdG,
    heavySurchargeTiyin,
    errandSurchargeTiyin,
    operatorSurchargeTiyin,
    tariffs,
    floorSurchargeTiyin,
    floorFreeFloors,
    urgentSurchargeTiyin,
    nightSurchargeTiyin,
    nightFromMinute,
    nightToMinute,
    timezone,
  };
}

export interface GeoPoint {
  readonly lat: number;
  readonly lon: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in whole metres. Geometry is the only place a fraction is allowed. */
export function straightLineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** Until a routing engine is connected: straight line times the road factor, integer maths. */
export function estimateRoadMeters(straightM: number, roadFactorPermille: number): number {
  return Math.floor((straightM * roadFactorPermille) / 1000);
}

export type DeliverySurchargeKind = 'heavy' | 'errand' | 'operator' | 'floor' | 'urgent' | 'night';

/**
 * The tariff for an order: of those already in force, the one that names the service kind and
 * the transport most exactly, and of equals the newest. `null` leaves the plain distance tiers.
 */
export function selectTariff(
  tariffs: readonly DeliveryTariff[],
  o: {
    readonly kind?: string | null;
    readonly vehicleKind?: string | null;
    readonly nowMs: number;
  },
): DeliveryTariff | null {
  const fits = (wanted: string, actual: string | null | undefined) =>
    wanted === '*' ? 0 : wanted === actual ? 1 : -1;
  let best: DeliveryTariff | null = null;
  let bestRank = -1;
  for (const t of tariffs) {
    if (t.effectiveFromMs > o.nowMs) continue;
    const service = fits(t.serviceKind, o.kind);
    const vehicle = fits(t.vehicleKind, o.vehicleKind);
    if (service < 0 || vehicle < 0) continue;
    const rank = service * 2 + vehicle;
    if (
      best === null ||
      rank > bestRank ||
      (rank === bestRank && t.effectiveFromMs > best.effectiveFromMs)
    ) {
      best = t;
      bestRank = rank;
    }
  }
  return best;
}

function baseFee(method: DeliveryTariffMethod, distanceM: number): number | null {
  switch (method.type) {
    case 'fixed':
      return method.feeTiyin;
    case 'tiers':
      return method.tiers.find((t) => distanceM <= t.upToM)?.feeTiyin ?? null;
    case 'base_per_km':
      return (
        method.baseTiyin +
        Math.floor((Math.max(0, distanceM - method.includedM) * method.perKmTiyin) / 1000)
      );
    case 'negotiated':
      return null;
  }
}

function isNight(nowMs: number, rules: DeliveryPricingRules): boolean {
  const from = rules.nightFromMinute ?? 0;
  const to = rules.nightToMinute ?? 0;
  if (from === to) return false;
  const minute = localMoment(nowMs, rules.timezone ?? 'Asia/Tashkent').minuteOfDay;
  // A night usually runs over midnight: from 22:00 to 06:00.
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

export interface DeliveryQuoteInput {
  /** Road distance from the pick-up point to the customer, metres. */
  readonly distanceM: number;
  readonly weightG?: number | null;
  /** "Go, buy and bring": the driver buys the goods. */
  readonly errand?: boolean;
  /** The order was typed in by an operator on the phone. */
  readonly byOperator?: boolean;
  /** The merchant offers free delivery for this order and pays the driver itself. */
  readonly merchantPays?: boolean;
  /** Order kind and courier transport: they pick the tariff. */
  readonly kind?: string | null;
  readonly vehicleKind?: string | null;
  /** The floor the goods are carried up to. */
  readonly floor?: number | null;
  readonly urgent?: boolean;
  /** When the price is asked; picks the tariff in force and tells night from day. */
  readonly nowMs?: number;
}

export type DeliveryQuote =
  | {
      readonly status: 'ok';
      /** Distance the price was taken for, after rounding down. */
      readonly distanceM: number;
      readonly baseFeeTiyin: number;
      readonly surcharges: readonly {
        readonly kind: DeliverySurchargeKind;
        readonly amountTiyin: number;
      }[];
      /** Base fee plus surcharges, kept inside the tariff's lowest and highest price. */
      readonly totalTiyin: number;
      /** What the customer sees and pays; 0 when the merchant pays. */
      readonly customerPaysTiyin: number;
      readonly merchantPaysTiyin: number;
    }
  /** Farther than the last tier: a dispatcher names the price and the customer confirms it. */
  | { readonly status: 'needs_dispatcher'; readonly distanceM: number };

/** The delivery price. Pure and integer-only, so the site and the app always show the same sum. */
export function quoteDelivery(
  input: DeliveryQuoteInput,
  rules: DeliveryPricingRules,
): DeliveryQuote {
  const raw = Math.max(0, Math.floor(input.distanceM));
  const distanceM = raw - (raw % rules.roundDownM);
  const tariff =
    input.nowMs === undefined
      ? null
      : selectTariff(rules.tariffs ?? [], {
          kind: input.kind,
          vehicleKind: input.vehicleKind,
          nowMs: input.nowMs,
        });
  const base = baseFee(tariff?.method ?? { type: 'tiers', tiers: [...rules.tiers] }, distanceM);
  if (base === null) return { status: 'needs_dispatcher', distanceM };

  const surcharges: { kind: DeliverySurchargeKind; amountTiyin: number }[] = [];
  if ((input.weightG ?? 0) > rules.heavyThresholdG && rules.heavySurchargeTiyin > 0) {
    surcharges.push({ kind: 'heavy', amountTiyin: rules.heavySurchargeTiyin });
  }
  if (input.errand === true && rules.errandSurchargeTiyin > 0) {
    surcharges.push({ kind: 'errand', amountTiyin: rules.errandSurchargeTiyin });
  }
  if (input.byOperator === true && rules.operatorSurchargeTiyin > 0) {
    surcharges.push({ kind: 'operator', amountTiyin: rules.operatorSurchargeTiyin });
  }
  const paidFloors = Math.max(0, (input.floor ?? 0) - (rules.floorFreeFloors ?? 0));
  if (paidFloors > 0 && (rules.floorSurchargeTiyin ?? 0) > 0) {
    surcharges.push({ kind: 'floor', amountTiyin: paidFloors * (rules.floorSurchargeTiyin ?? 0) });
  }
  if (input.urgent === true && (rules.urgentSurchargeTiyin ?? 0) > 0) {
    surcharges.push({ kind: 'urgent', amountTiyin: rules.urgentSurchargeTiyin ?? 0 });
  }
  if (
    input.nowMs !== undefined &&
    (rules.nightSurchargeTiyin ?? 0) > 0 &&
    isNight(input.nowMs, rules)
  ) {
    surcharges.push({ kind: 'night', amountTiyin: rules.nightSurchargeTiyin ?? 0 });
  }
  let totalTiyin = base + surcharges.reduce((sum, s) => sum + s.amountTiyin, 0);
  if (tariff?.minTiyin !== undefined) totalTiyin = Math.max(totalTiyin, tariff.minTiyin);
  if (tariff?.maxTiyin !== undefined) totalTiyin = Math.min(totalTiyin, tariff.maxTiyin);
  const merchantPays = input.merchantPays === true;
  return {
    status: 'ok',
    distanceM,
    baseFeeTiyin: base,
    surcharges,
    totalTiyin,
    customerPaysTiyin: merchantPays ? 0 : totalTiyin,
    merchantPaysTiyin: merchantPays ? totalTiyin : 0,
  };
}
