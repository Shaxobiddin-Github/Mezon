import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Obuna va tariflar';
/** A price change reaches merchants this long before it takes effect, unless marked urgent. */
const PRICE_NOTICE_DAYS = 30;

const days = (max: number) => z.number().int().min(0).max(max);
/** Money is whole tiyin (1 so'm = 100 tiyin), as everywhere else in the system. */
const priceTiyin = z.number().int().min(0).max(100_000_000_000);
/** Null means "no limit". */
const limit = z.number().int().min(1).max(1_000_000).nullable();

export const SUBSCRIPTION_PLANS = ['start', 'business', 'pro'] as const;
export type SubscriptionPlan = (typeof SUBSCRIPTION_PLANS)[number];

interface PlanDefaults {
  readonly title: string;
  readonly monthlyPriceTiyin: number;
  readonly maxStores: number | null;
  readonly maxDevices: number | null;
  readonly maxProducts: number | null;
}

/**
 * Starting values the owner confirmed on 2026-12-03 (specification 26.4): 0 / 149 000 /
 * 399 000 so'm a month, the free plan limited to 1 store, 1 kassa and 300 products. Store and
 * device limits of the paid plans are the ones the licence catalogue already uses.
 */
const PLAN_DEFAULTS: Readonly<Record<SubscriptionPlan, PlanDefaults>> = {
  start: {
    title: 'Start (bepul)',
    monthlyPriceTiyin: 0,
    maxStores: 1,
    maxDevices: 1,
    maxProducts: 300,
  },
  business: {
    title: 'Business',
    monthlyPriceTiyin: 14_900_000,
    maxStores: 3,
    maxDevices: 10,
    maxProducts: null,
  },
  pro: {
    title: 'Pro',
    monthlyPriceTiyin: 39_900_000,
    maxStores: null,
    maxDevices: null,
    maxProducts: null,
  },
};

function planSettings(plan: SubscriptionPlan) {
  const d = PLAN_DEFAULTS[plan];
  return {
    monthlyPriceTiyin: defineSetting({
      key: `billing.plans.${plan}.monthly_price_tiyin`,
      group: GROUP,
      title: `${d.title}: oylik narx (tiyin)`,
      schema: priceTiyin,
      defaultValue: d.monthlyPriceTiyin,
      scopes: ['region', 'organization'],
      minNoticeDays: PRICE_NOTICE_DAYS,
    }),
    maxStores: defineSetting({
      key: `billing.plans.${plan}.max_stores`,
      group: GROUP,
      title: `${d.title}: do'konlar soni chegarasi`,
      schema: limit,
      defaultValue: d.maxStores,
      scopes: ['organization'],
    }),
    maxDevices: defineSetting({
      key: `billing.plans.${plan}.max_devices`,
      group: GROUP,
      title: `${d.title}: kassa qurilmalari soni chegarasi`,
      schema: limit,
      defaultValue: d.maxDevices,
      scopes: ['organization'],
    }),
    maxProducts: defineSetting({
      key: `billing.plans.${plan}.max_products`,
      group: GROUP,
      title: `${d.title}: mahsulotlar soni chegarasi`,
      schema: limit,
      defaultValue: d.maxProducts,
      scopes: ['organization'],
    }),
  } as const;
}

export const SUBSCRIPTION_SETTINGS = {
  trialDays: defineSetting({
    key: 'billing.trial.days',
    group: GROUP,
    title: 'Bepul sinov davri (kun)',
    schema: days(365),
    defaultValue: 30,
    scopes: ['region', 'organization'],
  }),
  graceDays: defineSetting({
    key: 'billing.grace.days',
    group: GROUP,
    title: "Obuna tugagach to'liq ishlash muddati (kun)",
    schema: days(90),
    defaultValue: 7,
    scopes: ['organization'],
  }),
  extraStoreMonthlyPriceTiyin: defineSetting({
    key: 'billing.extra_store.monthly_price_tiyin',
    group: GROUP,
    title: "Qo'shimcha do'kon: oylik narx (tiyin)",
    schema: priceTiyin,
    defaultValue: 5_900_000,
    scopes: ['region', 'organization'],
    minNoticeDays: PRICE_NOTICE_DAYS,
  }),
  yearlyFreeMonths: defineSetting({
    key: 'billing.yearly.free_months',
    group: GROUP,
    title: "Yillik to'lovda bepul oylar soni",
    schema: z.number().int().min(0).max(11),
    defaultValue: 2,
    scopes: [],
  }),
  plans: {
    start: planSettings('start'),
    business: planSettings('business'),
    pro: planSettings('pro'),
  },
} as const;

export function subscriptionSettingDefinitions(): SettingDefinition<unknown>[] {
  const { plans, ...flat } = SUBSCRIPTION_SETTINGS;
  return [
    ...Object.values(flat),
    ...Object.values(plans).flatMap((p) => Object.values(p)),
  ] as SettingDefinition<unknown>[];
}

export interface SubscriptionTerms {
  readonly trialDays: number;
  readonly graceDays: number;
  readonly extraStoreMonthlyPriceTiyin: number;
  readonly yearlyFreeMonths: number;
  readonly plans: Readonly<
    Record<
      SubscriptionPlan,
      {
        readonly monthlyPriceTiyin: number;
        /** What a year costs when paid at once. */
        readonly yearlyPriceTiyin: number;
        readonly maxStores: number | null;
        readonly maxDevices: number | null;
        readonly maxProducts: number | null;
      }
    >
  >;
}

/** The subscription terms in force for one merchant (or for the platform when no context). */
export async function loadSubscriptionTerms(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<SubscriptionTerms> {
  const s = SUBSCRIPTION_SETTINGS;
  const [trialDays, graceDays, extraStoreMonthlyPriceTiyin, yearlyFreeMonths] = await Promise.all([
    settings.get(s.trialDays, context),
    settings.get(s.graceDays, context),
    settings.get(s.extraStoreMonthlyPriceTiyin, context),
    settings.get(s.yearlyFreeMonths, context),
  ]);
  const plan = async (name: SubscriptionPlan) => {
    const p = s.plans[name];
    const [monthlyPriceTiyin, maxStores, maxDevices, maxProducts] = await Promise.all([
      settings.get(p.monthlyPriceTiyin, context),
      settings.get(p.maxStores, context),
      settings.get(p.maxDevices, context),
      settings.get(p.maxProducts, context),
    ]);
    return {
      monthlyPriceTiyin,
      yearlyPriceTiyin: monthlyPriceTiyin * (12 - yearlyFreeMonths),
      maxStores,
      maxDevices,
      maxProducts,
    };
  };
  const [start, business, pro] = await Promise.all([plan('start'), plan('business'), plan('pro')]);
  return {
    trialDays,
    graceDays,
    extraStoreMonthlyPriceTiyin,
    yearlyFreeMonths,
    plans: { start, business, pro },
  };
}
