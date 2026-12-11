import type {
  CloudLedgerStore,
  CourierDayTotals,
  DayClosingRow,
  DeliveryOrderRow,
  LedgerLine,
  LedgerPosting,
} from '@mezon/db-cloud';
import type { UnixMs } from '@mezon/domain';
import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Platforma haqi va naqd daftar';
const FEE_NOTICE_DAYS = 14;
const fee = z.number().int().min(0).max(1_000_000_000);

/**
 * Platform fees (specification 5.2) and the calendar of the money journal. The sums are the
 * proposal to be checked in the pilot, so each one is a setting.
 */
export const ONLINE_COURIER_FEE_SOURCES = ['merchant_cash', 'payout'] as const;
export type OnlineCourierFeeSource = (typeof ONLINE_COURIER_FEE_SOURCES)[number];

export const LEDGER_SETTINGS = {
  courierFeeTiyin: defineSetting({
    key: 'delivery.fees.courier_tiyin',
    group: GROUP,
    title: 'Platforma haydovchisidan haq (tiyin)',
    schema: fee,
    defaultValue: 100_000,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  courierOperatorFeeTiyin: defineSetting({
    key: 'delivery.fees.courier_operator_tiyin',
    group: GROUP,
    title: 'Operator buyurtmasida haydovchidan haq (tiyin)',
    schema: fee,
    defaultValue: 200_000,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  merchantSmallFeeTiyin: defineSetting({
    key: 'delivery.fees.merchant_small_tiyin',
    group: GROUP,
    title: 'Sotuvchidan haq, kichik buyurtma (tiyin)',
    schema: fee,
    defaultValue: 100_000,
    scopes: ['region', 'organization'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  merchantLargeFeeTiyin: defineSetting({
    key: 'delivery.fees.merchant_large_tiyin',
    group: GROUP,
    title: 'Sotuvchidan haq, katta buyurtma (tiyin)',
    schema: fee,
    defaultValue: 200_000,
    scopes: ['region', 'organization'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  merchantLargeFromTiyin: defineSetting({
    key: 'delivery.fees.merchant_large_from_tiyin',
    group: GROUP,
    title: 'Katta buyurtma shu tovar summasidan boshlanadi (tiyin)',
    schema: fee,
    defaultValue: 3_000_000,
    scopes: ['region'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  merchantOwnCourierFeeTiyin: defineSetting({
    key: 'delivery.fees.merchant_own_courier_tiyin',
    group: GROUP,
    title: "Sotuvchi o'z kuryeri bilan yetkazganda haq (tiyin)",
    schema: fee,
    defaultValue: 100_000,
    scopes: ['region', 'organization'],
    minNoticeDays: FEE_NOTICE_DAYS,
  }),
  riskFundShareBp: defineSetting({
    key: 'delivery.fees.risk_fund_share_bp',
    group: GROUP,
    title: "Har haqdan xavf jamg'armasiga ulush (2000 = 20%)",
    schema: z.number().int().min(0).max(10_000),
    defaultValue: 2000,
    scopes: ['region'],
  }),
  /**
   * How a platform driver gets the delivery fee of an order the customer paid online.
   * `merchant_cash`: the merchant, who received the customer's payment, pays the driver in cash
   * when handing the goods over. `payout`: nothing changes hands at the counter; on delivery the
   * fee is credited to the driver's balance and charged to the merchant's account with the
   * platform, to be settled from the online payment.
   */
  onlineCourierFeeSource: defineSetting<OnlineCourierFeeSource>({
    key: 'delivery.ledger.online_courier_fee_source',
    group: GROUP,
    title:
      "Onlayn to'langan buyurtmada haydovchi yetkazish haqini qayerdan oladi (merchant_cash: sotuvchidan naqd, payout: onlayn to'lov ichidan balansiga)",
    schema: z.enum(ONLINE_COURIER_FEE_SOURCES),
    defaultValue: 'merchant_cash',
    scopes: ['region', 'organization'],
  }),
  dayOffsetMin: defineSetting({
    key: 'delivery.ledger.day_offset_min',
    group: GROUP,
    title: 'Hisob kuni: UTC dan farq (daqiqa; Toshkent = 300)',
    schema: z.number().int().min(-720).max(840),
    defaultValue: 300,
    scopes: ['region'],
  }),
} as const;

export function ledgerSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(LEDGER_SETTINGS);
}

export interface LedgerRules {
  readonly courierFeeTiyin: number;
  readonly courierOperatorFeeTiyin: number;
  readonly merchantSmallFeeTiyin: number;
  readonly merchantLargeFeeTiyin: number;
  readonly merchantLargeFromTiyin: number;
  readonly merchantOwnCourierFeeTiyin: number;
  readonly riskFundShareBp: number;
  readonly onlineCourierFeeSource: OnlineCourierFeeSource;
  readonly dayOffsetMin: number;
}

export async function loadLedgerRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<LedgerRules> {
  const s = LEDGER_SETTINGS;
  const [
    courierFeeTiyin,
    courierOperatorFeeTiyin,
    merchantSmallFeeTiyin,
    merchantLargeFeeTiyin,
    merchantLargeFromTiyin,
    merchantOwnCourierFeeTiyin,
    riskFundShareBp,
    onlineCourierFeeSource,
    dayOffsetMin,
  ] = await Promise.all([
    settings.get(s.courierFeeTiyin, context),
    settings.get(s.courierOperatorFeeTiyin, context),
    settings.get(s.merchantSmallFeeTiyin, context),
    settings.get(s.merchantLargeFeeTiyin, context),
    settings.get(s.merchantLargeFromTiyin, context),
    settings.get(s.merchantOwnCourierFeeTiyin, context),
    settings.get(s.riskFundShareBp, context),
    settings.get(s.onlineCourierFeeSource, context),
    settings.get(s.dayOffsetMin, context),
  ]);
  return {
    courierFeeTiyin,
    courierOperatorFeeTiyin,
    merchantSmallFeeTiyin,
    merchantLargeFeeTiyin,
    merchantLargeFromTiyin,
    merchantOwnCourierFeeTiyin,
    riskFundShareBp,
    onlineCourierFeeSource,
    dayOffsetMin,
  };
}

/** The local calendar day of a moment, `YYYY-MM-DD`. */
export function businessDayOf(atMs: UnixMs, dayOffsetMin: number): string {
  return new Date(Number(BigInt(atMs) + BigInt(dayOffsetMin) * 60_000n)).toISOString().slice(0, 10);
}

type OrderMoney = Pick<
  DeliveryOrderRow,
  | 'id'
  | 'organizationId'
  | 'source'
  | 'status'
  | 'paymentMethod'
  | 'courierAccountId'
  | 'courierKind'
  | 'goodsTotalTiyin'
  | 'deliveryFeeTiyin'
  | 'customerDeliveryFeeTiyin'
>;

/** A platform fee, split between the platform's income and the risk fund. */
function feeLines(
  from: Pick<LedgerLine, 'account' | 'ownerId'>,
  feeTiyin: bigint,
  riskFundShareBp: number,
): LedgerLine[] {
  if (feeTiyin <= 0n) return [];
  const risk = (feeTiyin * BigInt(riskFundShareBp)) / 10_000n;
  return [
    { ...from, amountTiyin: -feeTiyin, memo: 'platform_fee' },
    { account: 'platform_income', ownerId: null, amountTiyin: feeTiyin - risk },
    { account: 'risk_fund', ownerId: null, amountTiyin: risk },
  ];
}

/** The platform fees that fall due when an order is delivered, whoever holds the money. */
function deliveredFeeLines(order: OrderMoney, rules: LedgerRules): LedgerLine[] {
  const own = order.courierKind === 'own';
  const merchantFee = own
    ? rules.merchantOwnCourierFeeTiyin
    : order.goodsTotalTiyin >= BigInt(rules.merchantLargeFromTiyin)
      ? rules.merchantLargeFeeTiyin
      : rules.merchantSmallFeeTiyin;
  const courierFee = own
    ? 0
    : order.source === 'operator'
      ? rules.courierOperatorFeeTiyin
      : rules.courierFeeTiyin;
  return [
    ...feeLines(
      { account: 'courier_balance', ownerId: order.courierAccountId },
      BigInt(courierFee),
      rules.riskFundShareBp,
    ),
    ...feeLines(
      { account: 'merchant_account', ownerId: order.organizationId },
      BigInt(merchantFee),
      rules.riskFundShareBp,
    ),
  ];
}

/**
 * An order the customer paid in advance to the merchant's own Click or Payme (specification
 * 5.3): the courier carries no money of the customer.
 * - on the way, platform driver: the merchant already holds the delivery fee the customer paid,
 *   so it pays the driver the whole delivery fee at the counter, unless the setting says the
 *   fee is paid out from the online payment: then it is credited to the driver on delivery;
 * - delivered: the customer's payment is recorded on the merchant's bank side and the platform
 *   fees fall due;
 * - closed: nothing, no cash travelled.
 */
function onlineLinesFor(order: OrderMoney, rules: LedgerRules): LedgerLine[] {
  const courier = order.courierAccountId;
  const merchant = order.organizationId;
  const platformDriver = order.courierKind === 'platform';
  const payout = rules.onlineCourierFeeSource === 'payout';
  if (order.status === 'on_the_way' && platformDriver && !payout) {
    return [
      {
        account: 'courier_cash',
        ownerId: courier,
        amountTiyin: order.deliveryFeeTiyin,
        memo: 'delivery_fee_from_merchant',
      },
      { account: 'merchant_cash', ownerId: merchant, amountTiyin: -order.deliveryFeeTiyin },
    ];
  }
  if (order.status === 'delivered') {
    const paid = order.goodsTotalTiyin + order.customerDeliveryFeeTiyin;
    return [
      { account: 'customer', ownerId: null, amountTiyin: -paid },
      { account: 'bank', ownerId: merchant, amountTiyin: paid, memo: 'paid_online' },
      ...(platformDriver && payout
        ? ([
            {
              account: 'courier_balance',
              ownerId: courier,
              amountTiyin: order.deliveryFeeTiyin,
              memo: 'delivery_fee_payout',
            },
            {
              account: 'merchant_account',
              ownerId: merchant,
              amountTiyin: -order.deliveryFeeTiyin,
              memo: 'delivery_fee_payout',
            },
          ] satisfies LedgerLine[])
        : []),
      ...deliveredFeeLines(order, rules),
    ];
  }
  return [];
}

/**
 * The money lines an order's new status brings (specification 5.3 and 5.6), for a cash order:
 * - on the way, platform driver: the driver buys the goods from the merchant with own cash,
 *   less the delivery fee when the merchant offers free delivery;
 * - delivered: the customer pays the courier the goods and the delivery fee; the platform fees
 *   fall due (only a delivered order is charged);
 * - closed, own courier: the courier brings the customer's money to the merchant.
 * Pure. Every group it returns sums to zero.
 */
export function ledgerLinesFor(order: OrderMoney, rules: LedgerRules): LedgerLine[] {
  if (order.courierKind === null) return [];
  if (order.paymentMethod !== 'cash') return onlineLinesFor(order, rules);
  const courier = order.courierAccountId;
  const merchant = order.organizationId;
  const own = order.courierKind === 'own';
  const goods = order.goodsTotalTiyin;
  const customerFee = order.customerDeliveryFeeTiyin;
  const merchantFeeShare = order.deliveryFeeTiyin - customerFee;

  if (order.status === 'on_the_way' && !own) {
    return [
      {
        account: 'courier_cash',
        ownerId: courier,
        amountTiyin: -goods,
        memo: 'to_merchant_for_goods',
      },
      { account: 'merchant_cash', ownerId: merchant, amountTiyin: goods },
      {
        account: 'courier_cash',
        ownerId: courier,
        amountTiyin: merchantFeeShare,
        memo: 'delivery_fee_from_merchant',
      },
      { account: 'merchant_cash', ownerId: merchant, amountTiyin: -merchantFeeShare },
    ];
  }
  if (order.status === 'delivered') {
    return [
      { account: 'customer', ownerId: null, amountTiyin: -(goods + customerFee) },
      { account: 'courier_cash', ownerId: courier, amountTiyin: goods, memo: 'from_customer' },
      {
        account: 'courier_cash',
        ownerId: courier,
        amountTiyin: customerFee,
        // With an own courier the delivery fee stays with the shop: it is not the courier's.
        memo: own ? 'from_customer' : 'delivery_fee_from_customer',
      },
      ...deliveredFeeLines(order, rules),
    ];
  }
  if (order.status === 'closed' && own) {
    const brought = goods + customerFee;
    return [
      {
        account: 'courier_cash',
        ownerId: courier,
        amountTiyin: -brought,
        memo: 'handed_to_merchant',
      },
      { account: 'merchant_cash', ownerId: merchant, amountTiyin: brought },
    ];
  }
  return [];
}

export interface CourierDayReport extends CourierDayTotals {
  readonly courierAccountId: string;
  readonly businessDay: string;
  /** Cash the courier holds from this day's orders. */
  readonly inHandTiyin: bigint;
  /** In hand less what is the courier's own. Zero when everything is accounted for. */
  readonly differenceTiyin: bigint;
  readonly closed: DayClosingRow | null;
}

export class LedgerError extends Error {
  constructor(
    readonly code: 'DAY_DOES_NOT_BALANCE',
    readonly report: CourierDayReport,
  ) {
    super(code);
    this.name = 'LedgerError';
  }
}

/** The cash journal of deliveries and the courier's day (specification 5.3 and 5.4). */
export class LedgerService {
  constructor(
    private readonly o: {
      readonly store: CloudLedgerStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  /**
   * To be called after every status move of an order. Safe to call twice for the same move:
   * the posting key is the order and its status, and a key is written once.
   */
  async orderMoved(order: DeliveryOrderRow): Promise<boolean> {
    const rules = await loadLedgerRules(this.o.settings, {
      regionId: order.regionId,
      organizationId: order.organizationId,
    });
    const lines = ledgerLinesFor(order, rules);
    if (lines.length === 0) return false;
    const nowMs = this.o.clock.nowMs();
    const posting: LedgerPosting = {
      postingKey: `order:${order.id}:${order.status}`,
      orderId: order.id,
      businessDay: businessDayOf(nowMs, rules.dayOffsetMin),
      occurredAtMs: nowMs,
      lines,
    };
    return this.o.store.post(posting, nowMs);
  }

  async courierDay(courierAccountId: string, businessDay: string): Promise<CourierDayReport> {
    const [totals, closed] = await Promise.all([
      this.o.store.courierDayTotals(courierAccountId, businessDay),
      this.o.store.getDayClosing(courierAccountId, businessDay),
    ]);
    const inHandTiyin =
      totals.collectedTiyin - totals.paidToMerchantsTiyin - totals.handedOverTiyin;
    return {
      courierAccountId,
      businessDay,
      ...totals,
      inHandTiyin,
      differenceTiyin: inHandTiyin - totals.earnedTiyin,
      closed,
    };
  }

  /**
   * Closes a courier's day. Only a day with no difference closes: every tiyin taken from
   * customers went to a merchant or is the courier's own fee. Closing again changes nothing.
   */
  async closeCourierDay(
    courierAccountId: string,
    businessDay: string,
    closedBy: string,
  ): Promise<CourierDayReport> {
    const report = await this.courierDay(courierAccountId, businessDay);
    if (report.closed) return report;
    if (report.differenceTiyin !== 0n) throw new LedgerError('DAY_DOES_NOT_BALANCE', report);
    await this.o.store.saveDayClosing({
      courierAccountId,
      businessDay,
      totals: report,
      keptTiyin: report.inHandTiyin,
      closedBy,
      nowMs: this.o.clock.nowMs(),
    });
    return this.courierDay(courierAccountId, businessDay);
  }
}
