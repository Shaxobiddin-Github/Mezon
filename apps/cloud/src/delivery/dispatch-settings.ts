import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Buyurtmani tarqatish';
const seconds = z.number().int().min(5).max(3600);

const StageSchema = z.strictObject({
  /** `own`: the merchant's own couriers. `platform`: platform drivers. */
  audience: z.enum(['own', 'platform']),
  /** Road distance from the courier to the pick-up point; null means no limit. */
  radiusM: z.number().int().min(100).max(200_000).nullable(),
  /** Only the nearest so many; null means everyone in the radius. */
  maxCouriers: z.number().int().min(1).max(100).nullable(),
  /** `sequential`: one at a time, in order. `broadcast`: all at once, the first to accept wins. */
  mode: z.enum(['sequential', 'broadcast']),
  /** How long one offer (sequential) or the whole stage (broadcast) stays open. */
  windowSec: seconds,
});
export type DispatchStage = z.infer<typeof StageSchema>;

const TransportLimitSchema = z.strictObject({
  /** Longest delivery this transport takes; null means any. */
  maxDistanceM: z.number().int().min(100).max(1_000_000).nullable(),
  maxWeightG: z.number().int().min(100).max(10_000_000).nullable(),
  /** Orders carried at the same time. */
  maxOrders: z.number().int().min(1).max(10),
});
export type TransportLimit = z.infer<typeof TransportLimitSchema>;

/**
 * How an order is offered to couriers (specification 6.1). The windows and distances are
 * guesses to be measured in the pilot, so the whole ladder is a setting.
 */
export const DISPATCH_SETTINGS = {
  stages: defineSetting({
    key: 'delivery.dispatch.stages',
    group: GROUP,
    title: 'Tarqatish bosqichlari (kimga, masofa, usul, vaqt)',
    schema: z.array(StageSchema).min(1).max(10),
    defaultValue: [
      { audience: 'own', radiusM: null, maxCouriers: 1, mode: 'sequential', windowSec: 45 },
      { audience: 'platform', radiusM: 1500, maxCouriers: 3, mode: 'sequential', windowSec: 25 },
      { audience: 'platform', radiusM: 3000, maxCouriers: null, mode: 'broadcast', windowSec: 30 },
      { audience: 'platform', radiusM: 8000, maxCouriers: null, mode: 'broadcast', windowSec: 60 },
    ] satisfies DispatchStage[],
    scopes: ['region', 'organization'],
  }),
  pilotBelowOnline: defineSetting({
    key: 'delivery.dispatch.pilot.below_online',
    group: GROUP,
    title: "Pilot rejimi: onlayn haydovchi shundan kam bo'lsa taklif hammaga birdan (0 = o'chiq)",
    schema: z.number().int().min(0).max(1000),
    defaultValue: 10,
    scopes: ['region'],
  }),
  pilotWindowSec: defineSetting({
    key: 'delivery.dispatch.pilot.window_sec',
    group: GROUP,
    title: 'Pilot rejimi: bir urinish vaqti (soniya)',
    schema: seconds,
    defaultValue: 60,
    scopes: ['region'],
  }),
  pilotRounds: defineSetting({
    key: 'delivery.dispatch.pilot.rounds',
    group: GROUP,
    title: 'Pilot rejimi: urinishlar soni',
    schema: z.number().int().min(1).max(10),
    defaultValue: 2,
    scopes: ['region'],
  }),
  startStatusByKind: defineSetting({
    key: 'delivery.dispatch.start_status_by_kind',
    group: GROUP,
    title:
      "Haydovchi qidirish qaysi holatda boshlanadi (buyurtma turi bo'yicha; `default` qolganlari uchun)",
    schema: z.record(
      z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
      z.enum(['new', 'accepted', 'preparing', 'ready']),
    ),
    // Specification 6.1: a shop order once the merchant accepts it, a parcel or an errand at once.
    defaultValue: {
      default: 'accepted',
      goods: 'accepted',
      food: 'preparing',
      parcel: 'new',
      errand: 'new',
    },
    scopes: ['region', 'organization'],
  }),
  locationMaxAgeSec: defineSetting({
    key: 'delivery.dispatch.location_max_age_sec',
    group: GROUP,
    title: "Haydovchi joylashuvi shundan eski bo'lsa hisobga olinmaydi (soniya)",
    schema: z.number().int().min(10).max(3600),
    defaultValue: 120,
    scopes: ['region'],
  }),
  transportLimits: defineSetting({
    key: 'delivery.dispatch.transport_limits',
    group: GROUP,
    title: "Transport chegaralari (masofa, og'irlik, bir vaqtdagi buyurtmalar)",
    schema: z.strictObject({
      foot: TransportLimitSchema,
      bike: TransportLimitSchema,
      car: TransportLimitSchema,
    }),
    defaultValue: {
      foot: { maxDistanceM: 1000, maxWeightG: 5000, maxOrders: 1 },
      bike: { maxDistanceM: 5000, maxWeightG: 15_000, maxOrders: 2 },
      car: { maxDistanceM: null, maxWeightG: null, maxOrders: 2 },
    },
    scopes: ['region'],
  }),
} as const;

/** Courier discipline (specification 6.3). Refusing an offer is never punished. */
export const DISCIPLINE_SETTINGS = {
  missedOffersOffline: defineSetting({
    key: 'delivery.discipline.missed_offers_offline',
    group: 'Haydovchi intizomi',
    title:
      "Ketma-ket shuncha taklif javobsiz qolsa haydovchi avtomatik oflayn bo'ladi (0 = o'chiq)",
    schema: z.number().int().min(0).max(100),
    defaultValue: 3,
    // One clock serves every region, so this is a platform-wide number.
    scopes: [],
  }),
} as const;

const NO_COURIER_GROUP = 'Haydovchi topilmasa';
const tiyin = z.number().int().min(0).max(1_000_000_000);

/**
 * What happens while nobody takes an order (specification 6.2). Every time and amount is the
 * specification's proposal, to be measured in the pilot.
 */
export const NO_COURIER_SETTINGS = {
  dispatcherAlertSec: defineSetting({
    key: 'delivery.no_courier.dispatcher_alert_sec',
    group: NO_COURIER_GROUP,
    title: "Qidiruv boshidan shuncha soniyada buyurtma dispetcherda qizil bo'ladi",
    schema: z.number().int().min(10).max(86_400),
    defaultValue: 120,
    scopes: ['region'],
  }),
  customerChoiceSec: defineSetting({
    key: 'delivery.no_courier.customer_choice_sec',
    group: NO_COURIER_GROUP,
    title: 'Qidiruv boshidan shuncha soniyada xaridorga tanlov beriladi',
    schema: z.number().int().min(10).max(86_400),
    defaultValue: 360,
    scopes: ['region'],
  }),
  autoCancelSec: defineSetting({
    key: 'delivery.no_courier.auto_cancel_sec',
    group: NO_COURIER_GROUP,
    title:
      'Qidiruv boshidan shuncha soniyada buyurtma avtomatik bekor qilinadi (0 = bekor qilinmaydi)',
    schema: z.number().int().min(0).max(86_400),
    defaultValue: 960,
    scopes: ['region', 'organization'],
  }),
  cancelReason: defineSetting({
    key: 'delivery.no_courier.cancel_reason',
    group: NO_COURIER_GROUP,
    title: "Avtomatik bekor qilish sababi (bekor qilish sabablari ro'yxatidagi kalit)",
    schema: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/),
    defaultValue: 'no_courier',
    scopes: ['region'],
  }),
  compensationBp: defineSetting({
    key: 'delivery.no_courier.prepared_compensation_bp',
    group: NO_COURIER_GROUP,
    title:
      "Tayyorlab bo'lingan buyurtma bekor bo'lsa sotuvchiga jamg'armadan qoplama (tovar summasidan, 5000 = 50%)",
    schema: z.number().int().min(0).max(10_000),
    defaultValue: 5000,
    scopes: ['region'],
  }),
  compensationKinds: defineSetting({
    key: 'delivery.no_courier.compensation_kinds',
    group: NO_COURIER_GROUP,
    title: 'Qoplama beriladigan buyurtma turlari',
    schema: z.array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)).max(20),
    defaultValue: ['food'],
    scopes: ['region'],
  }),
  dispatcherBonusTiyin: defineSetting({
    key: 'delivery.no_courier.dispatcher_bonus_tiyin',
    group: NO_COURIER_GROUP,
    title: "Dispetcher qo'shadigan ustama, platforma hisobidan (tiyin)",
    schema: tiyin,
    defaultValue: 300_000,
    scopes: ['region'],
  }),
  dispatcherBonusDailyMax: defineSetting({
    key: 'delivery.no_courier.dispatcher_bonus_daily_max',
    group: NO_COURIER_GROUP,
    title: "Dispetcher ustamasi: kuniga eng ko'pi (dona)",
    schema: z.number().int().min(0).max(10_000),
    defaultValue: 20,
    scopes: ['region'],
  }),
  customerBonusTiyin: defineSetting({
    key: 'delivery.no_courier.customer_bonus_tiyin',
    group: NO_COURIER_GROUP,
    title: "Xaridor o'zi qo'shadigan ustama (tiyin)",
    schema: tiyin,
    defaultValue: 200_000,
    scopes: ['region'],
  }),
  customerExtraWaitSec: defineSetting({
    key: 'delivery.no_courier.customer_extra_wait_sec',
    group: NO_COURIER_GROUP,
    title: 'Xaridor "yana kutaman" desa qo\'shiladigan vaqt (soniya)',
    schema: z.number().int().min(0).max(86_400),
    defaultValue: 600,
    scopes: ['region'],
  }),
} as const;

export interface NoCourierRules {
  readonly dispatcherAlertSec: number;
  readonly customerChoiceSec: number;
  readonly autoCancelSec: number;
  readonly cancelReason: string;
  readonly compensationBp: number;
  readonly compensationKinds: readonly string[];
}

export async function loadNoCourierRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<NoCourierRules> {
  const s = NO_COURIER_SETTINGS;
  const [
    dispatcherAlertSec,
    customerChoiceSec,
    autoCancelSec,
    cancelReason,
    compensationBp,
    compensationKinds,
  ] = await Promise.all([
    settings.get(s.dispatcherAlertSec, context),
    settings.get(s.customerChoiceSec, context),
    settings.get(s.autoCancelSec, context),
    settings.get(s.cancelReason, context),
    settings.get(s.compensationBp, context),
    settings.get(s.compensationKinds, context),
  ]);
  return {
    dispatcherAlertSec,
    customerChoiceSec,
    autoCancelSec,
    cancelReason,
    compensationBp,
    compensationKinds,
  };
}

export function dispatchSettingDefinitions(): SettingDefinition<unknown>[] {
  return [
    ...Object.values(DISPATCH_SETTINGS),
    ...Object.values(NO_COURIER_SETTINGS),
    ...Object.values(DISCIPLINE_SETTINGS),
  ];
}

export interface DispatchRules {
  readonly stages: readonly DispatchStage[];
  readonly pilotBelowOnline: number;
  readonly pilotWindowSec: number;
  readonly pilotRounds: number;
  readonly locationMaxAgeSec: number;
  readonly transportLimits: Readonly<Record<'foot' | 'bike' | 'car', TransportLimit>>;
}

export async function loadDispatchRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<DispatchRules> {
  const s = DISPATCH_SETTINGS;
  const [
    stages,
    pilotBelowOnline,
    pilotWindowSec,
    pilotRounds,
    locationMaxAgeSec,
    transportLimits,
  ] = await Promise.all([
    settings.get(s.stages, context),
    settings.get(s.pilotBelowOnline, context),
    settings.get(s.pilotWindowSec, context),
    settings.get(s.pilotRounds, context),
    settings.get(s.locationMaxAgeSec, context),
    settings.get(s.transportLimits, context),
  ]);
  return {
    stages,
    pilotBelowOnline,
    pilotWindowSec,
    pilotRounds,
    locationMaxAgeSec,
    transportLimits,
  };
}
