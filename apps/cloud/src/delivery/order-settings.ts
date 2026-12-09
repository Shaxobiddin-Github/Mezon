import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Buyurtma hayot sikli';
const minutes = (max: number) => z.number().int().min(1).max(max);
const reasonKey = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

/**
 * Time limits and choices of the order life cycle (specification section 3). The numbers are
 * the proposal for the pilot, so each one is a setting a region or one merchant may change.
 */
export const DELIVERY_ORDER_SETTINGS = {
  acceptLimitMin: defineSetting({
    key: 'delivery.orders.accept_limit_min',
    group: GROUP,
    title: 'Sotuvchi buyurtmani qabul qilishi uchun vaqt (daqiqa)',
    schema: minutes(120),
    defaultValue: 5,
    scopes: ['region', 'organization'],
  }),
  prepMinutesOptions: defineSetting({
    key: 'delivery.orders.prep_minutes_options',
    group: GROUP,
    title: 'Tayyorlash vaqti tanlovlari (daqiqa)',
    schema: z.array(minutes(600)).min(1).max(12),
    defaultValue: [5, 10, 15, 20, 30, 45],
    scopes: ['region', 'organization'],
  }),
  prepSlackMin: defineSetting({
    key: 'delivery.orders.prep_slack_min',
    group: GROUP,
    title: "Tayyorlash vaqtiga qo'shimcha (daqiqa)",
    schema: minutes(240),
    defaultValue: 10,
    scopes: ['region', 'organization'],
  }),
  courierArrivalLimitMin: defineSetting({
    key: 'delivery.orders.courier_arrival_limit_min',
    group: GROUP,
    title: 'Kuryer tayyor buyurtmaga yetib kelishi uchun vaqt (daqiqa)',
    schema: minutes(240),
    defaultValue: 10,
    scopes: ['region', 'organization'],
  }),
  roadSpeedMPerMin: defineSetting({
    key: 'delivery.orders.road_speed_m_per_min',
    group: GROUP,
    title: "Yo'l vaqtini baholash uchun tezlik (daqiqasiga metr)",
    schema: z.number().int().min(50).max(2000),
    defaultValue: 300,
    scopes: ['region'],
  }),
  roadSlackMin: defineSetting({
    key: 'delivery.orders.road_slack_min',
    group: GROUP,
    title: "Yo'l vaqtiga qo'shimcha (daqiqa)",
    schema: minutes(240),
    defaultValue: 15,
    scopes: ['region', 'organization'],
  }),
  closeLimitMin: defineSetting({
    key: 'delivery.orders.close_limit_min',
    group: GROUP,
    title: 'Sotuvchi pulni olganini tasdiqlashi uchun vaqt (daqiqa)',
    schema: minutes(10_080),
    defaultValue: 720,
    scopes: ['region', 'organization'],
  }),
  cancelReasons: defineSetting({
    key: 'delivery.orders.cancel_reasons',
    group: GROUP,
    title: 'Bekor qilishning tayyor sabablari',
    schema: z.array(reasonKey).min(1).max(20),
    defaultValue: [
      'customer_changed_mind',
      'out_of_stock',
      'merchant_busy',
      'not_accepted_in_time',
      'no_courier',
    ],
    scopes: ['region'],
  }),
  onlinePaymentBefore: defineSetting({
    key: 'delivery.orders.online_payment_before',
    group: GROUP,
    title:
      "Onlayn to'lanadigan buyurtma qaysi qadamdan oldin to'langan bo'lishi shart (accepted, on_the_way yoki never)",
    schema: z.enum(['accepted', 'on_the_way', 'never']),
    // Specification 5.3: the customer pays the merchant's Click or Payme in advance.
    defaultValue: 'accepted',
    scopes: ['region', 'organization'],
  }),
  /** The reason the system writes when nobody accepted the order in time. */
  autoCancelReason: defineSetting({
    key: 'delivery.orders.auto_cancel_reason',
    group: GROUP,
    title: "Avtomatik bekor qilish sababi (ro'yxatdagi kalit)",
    schema: reasonKey,
    defaultValue: 'not_accepted_in_time',
    scopes: ['region'],
  }),
} as const;

export function deliveryOrderSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(DELIVERY_ORDER_SETTINGS);
}

export interface DeliveryOrderRules {
  readonly acceptLimitMin: number;
  readonly prepMinutesOptions: readonly number[];
  readonly prepSlackMin: number;
  readonly courierArrivalLimitMin: number;
  readonly roadSpeedMPerMin: number;
  readonly roadSlackMin: number;
  readonly closeLimitMin: number;
  readonly cancelReasons: readonly string[];
  readonly autoCancelReason: string;
}

export async function loadDeliveryOrderRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<DeliveryOrderRules> {
  const s = DELIVERY_ORDER_SETTINGS;
  const [
    acceptLimitMin,
    prepMinutesOptions,
    prepSlackMin,
    courierArrivalLimitMin,
    roadSpeedMPerMin,
    roadSlackMin,
    closeLimitMin,
    cancelReasons,
    autoCancelReason,
  ] = await Promise.all([
    settings.get(s.acceptLimitMin, context),
    settings.get(s.prepMinutesOptions, context),
    settings.get(s.prepSlackMin, context),
    settings.get(s.courierArrivalLimitMin, context),
    settings.get(s.roadSpeedMPerMin, context),
    settings.get(s.roadSlackMin, context),
    settings.get(s.closeLimitMin, context),
    settings.get(s.cancelReasons, context),
    settings.get(s.autoCancelReason, context),
  ]);
  return {
    acceptLimitMin,
    prepMinutesOptions,
    prepSlackMin,
    courierArrivalLimitMin,
    roadSpeedMPerMin,
    roadSlackMin,
    closeLimitMin,
    cancelReasons,
    autoCancelReason,
  };
}
