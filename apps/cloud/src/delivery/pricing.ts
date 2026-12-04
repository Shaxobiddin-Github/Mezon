import { z } from 'zod';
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
  ] = await Promise.all([
    settings.get(s.tiers, context),
    settings.get(s.roundDownM, context),
    settings.get(s.roadFactorPermille, context),
    settings.get(s.heavyThresholdG, context),
    settings.get(s.heavySurchargeTiyin, context),
    settings.get(s.errandSurchargeTiyin, context),
    settings.get(s.operatorSurchargeTiyin, context),
  ]);
  return {
    tiers,
    roundDownM,
    roadFactorPermille,
    heavyThresholdG,
    heavySurchargeTiyin,
    errandSurchargeTiyin,
    operatorSurchargeTiyin,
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

export type DeliverySurchargeKind = 'heavy' | 'errand' | 'operator';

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
      /** Base fee plus surcharges: what the delivery costs. */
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
  const tier = rules.tiers.find((t) => distanceM <= t.upToM);
  if (!tier) return { status: 'needs_dispatcher', distanceM };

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
  const totalTiyin = tier.feeTiyin + surcharges.reduce((sum, s) => sum + s.amountTiyin, 0);
  const merchantPays = input.merchantPays === true;
  return {
    status: 'ok',
    distanceM,
    baseFeeTiyin: tier.feeTiyin,
    surcharges,
    totalTiyin,
    customerPaysTiyin: merchantPays ? 0 : totalTiyin,
    merchantPaysTiyin: merchantPays ? totalTiyin : 0,
  };
}
