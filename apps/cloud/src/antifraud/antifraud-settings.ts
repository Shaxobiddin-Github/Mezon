import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';
import type { FraudThresholds } from './rules.js';

const GROUP = 'Firibgarlikka qarshi';
const SCOPES = ['region', 'organization'] as const;
const count = z.number().int().min(0).max(1000);
const reasonKey = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

/**
 * Thresholds of the anti-fraud rules (specification section 12.11). The numbers are a first
 * guess for the pilot, so every one is a setting; 0 switches its rule off. The whole check is
 * off until it is switched on for the platform, a region or one merchant.
 */
export const ANTIFRAUD_SETTINGS = {
  enabled: defineSetting({
    key: 'antifraud.enabled',
    group: GROUP,
    title: "Firibgarlik belgilarini tekshirish (faqat belgi qo'yadi, bloklamaydi)",
    schema: z.boolean(),
    defaultValue: false,
    scopes: SCOPES,
  }),
  doorRefusalsThreshold: defineSetting({
    key: 'antifraud.door_refusals.threshold',
    group: GROUP,
    title: "Eshik oldida rad etishlar soni, shundan boshlab belgi qo'yiladi (0 — o'chiq)",
    schema: count,
    defaultValue: 2,
    scopes: SCOPES,
  }),
  doorRefusalsWindowDays: defineSetting({
    key: 'antifraud.door_refusals.window_days',
    group: GROUP,
    title: 'Eshik oldida rad etishlar necha kun ichida sanaladi',
    schema: z.number().int().min(1).max(3650),
    defaultValue: 90,
    scopes: SCOPES,
  }),
  cancellationsThreshold: defineSetting({
    key: 'antifraud.cancellations.threshold',
    group: GROUP,
    title: "Bekor qilishlar soni, shundan boshlab belgi qo'yiladi (0 — o'chiq)",
    schema: count,
    defaultValue: 3,
    scopes: SCOPES,
  }),
  cancellationsWindowDays: defineSetting({
    key: 'antifraud.cancellations.window_days',
    group: GROUP,
    title: 'Bekor qilishlar necha kun ichida sanaladi',
    schema: z.number().int().min(1).max(3650),
    defaultValue: 30,
    scopes: SCOPES,
  }),
  /** Only the customer's own cancellations count; "out of stock" is not the customer's fault. */
  cancellationReasons: defineSetting({
    key: 'antifraud.cancellations.reasons',
    group: GROUP,
    title: 'Sanaladigan bekor qilish sabablari (kalitlar)',
    schema: z.array(reasonKey).max(20),
    defaultValue: ['customer_changed_mind'],
    scopes: SCOPES,
  }),
  ordersPerPhoneThreshold: defineSetting({
    key: 'antifraud.orders_per_phone.threshold',
    group: GROUP,
    title: "Bitta telefondan buyurtmalar soni, shundan boshlab belgi qo'yiladi (0 — o'chiq)",
    schema: count,
    defaultValue: 5,
    scopes: SCOPES,
  }),
  ordersPerPhoneWindowHours: defineSetting({
    key: 'antifraud.orders_per_phone.window_hours',
    group: GROUP,
    title: 'Bitta telefondan buyurtmalar necha soat ichida sanaladi',
    schema: z.number().int().min(1).max(8760),
    defaultValue: 24,
    scopes: SCOPES,
  }),
  newAccountMinDelivered: defineSetting({
    key: 'antifraud.new_account.min_delivered_orders',
    group: GROUP,
    title: 'Nechta yetkazilgan buyurtmadan keyin mijoz "yangi" hisoblanmaydi',
    schema: count,
    defaultValue: 1,
    scopes: SCOPES,
  }),
  newAccountCashLimitTiyin: defineSetting({
    key: 'antifraud.new_account.cash_limit_tiyin',
    group: GROUP,
    title: "Yangi mijoz uchun naqd buyurtma chegarasi, tiyin (0 — o'chiq)",
    schema: z.number().int().min(0).max(1_000_000_000_000),
    defaultValue: 50_000_000,
    scopes: SCOPES,
  }),
} as const;

export function antifraudSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(ANTIFRAUD_SETTINGS);
}

export interface AntifraudRules extends FraudThresholds {
  readonly enabled: boolean;
  readonly doorRefusalsWindowDays: number;
  readonly cancellationsWindowDays: number;
  readonly cancellationReasons: readonly string[];
  readonly ordersPerPhoneWindowHours: number;
}

export async function loadAntifraudRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<AntifraudRules> {
  const s = ANTIFRAUD_SETTINGS;
  const [
    enabled,
    doorRefusals,
    doorRefusalsWindowDays,
    cancellations,
    cancellationsWindowDays,
    cancellationReasons,
    ordersPerPhone,
    ordersPerPhoneWindowHours,
    newAccountMinDelivered,
    cashLimit,
  ] = await Promise.all([
    settings.get(s.enabled, context),
    settings.get(s.doorRefusalsThreshold, context),
    settings.get(s.doorRefusalsWindowDays, context),
    settings.get(s.cancellationsThreshold, context),
    settings.get(s.cancellationsWindowDays, context),
    settings.get(s.cancellationReasons, context),
    settings.get(s.ordersPerPhoneThreshold, context),
    settings.get(s.ordersPerPhoneWindowHours, context),
    settings.get(s.newAccountMinDelivered, context),
    settings.get(s.newAccountCashLimitTiyin, context),
  ]);
  return {
    enabled,
    doorRefusals,
    doorRefusalsWindowDays,
    cancellations,
    cancellationsWindowDays,
    cancellationReasons,
    ordersPerPhone,
    ordersPerPhoneWindowHours,
    newAccountMinDelivered,
    newAccountCashLimitTiyin: BigInt(cashLimit),
  };
}
