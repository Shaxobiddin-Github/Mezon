import type {
  CloudFinanceStore,
  RevenueGroupBy,
  RevenueRow,
  RiskFundPayoutRow,
  RiskFundPayoutStatus,
  RiskFundRecipientKind,
  RiskFundTotals,
} from '@mezon/db-cloud';
import type { UnixMs } from '@mezon/domain';
import { z } from 'zod';
import { LEDGER_SETTINGS, businessDayOf } from '../delivery/ledger.js';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingsService } from '../settings/settings-service.js';

const GROUP = "Moliya hisobotlari va xavf jamg'armasi";

/**
 * Switches and limits of the money reports and the risk fund (specification 14.1, 14.2). Both
 * parts start switched off, and every number is a setting: none of them is decided yet.
 */
export const FINANCE_SETTINGS = {
  reportsEnabled: defineSetting({
    key: 'finance.reports.enabled',
    group: GROUP,
    title: 'Platforma haqi hisobotlari yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['platform'],
  }),
  reportMaxRangeDays: defineSetting({
    key: 'finance.reports.max_range_days',
    group: GROUP,
    title: 'Bitta hisobotdagi eng uzun davr (kun)',
    schema: z.number().int().min(1).max(3660),
    defaultValue: 92,
    scopes: ['platform'],
  }),
  payoutsEnabled: defineSetting({
    key: 'finance.risk_fund.payouts_enabled',
    group: GROUP,
    title: "Xavf jamg'armasidan to'lov yoqilgan",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['platform'],
  }),
  payoutMaxTiyin: defineSetting({
    key: 'finance.risk_fund.payout_max_tiyin',
    group: GROUP,
    title: "Bitta to'lovning eng katta summasi (tiyin; 0 = cheklov yo'q)",
    schema: z.number().int().min(0).max(1_000_000_000_000),
    defaultValue: 100_000_000,
    scopes: ['platform'],
  }),
  secondPersonRequired: defineSetting({
    key: 'finance.risk_fund.second_person_required',
    group: GROUP,
    title: "To'lovni so'ragan xodim o'zi tasdiqlay olmaydi",
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['platform'],
  }),
  reasonMinChars: defineSetting({
    key: 'finance.risk_fund.reason_min_chars',
    group: GROUP,
    title: "To'lov sababining eng qisqa uzunligi (belgi)",
    schema: z.number().int().min(1).max(500),
    defaultValue: 10,
    scopes: ['platform'],
  }),
} as const;

export function financeSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(FINANCE_SETTINGS);
}

export type FinanceErrorCode =
  | 'REPORTS_OFF'
  | 'PAYOUTS_OFF'
  | 'RANGE_INVALID'
  | 'RANGE_TOO_LONG'
  | 'REASON_TOO_SHORT'
  | 'AMOUNT_TOO_LARGE'
  | 'NOT_FOUND'
  | 'ALREADY_DECIDED'
  | 'SAME_PERSON'
  | 'INSUFFICIENT_FUND';

export class FinanceError extends Error {
  constructor(
    readonly code: FinanceErrorCode,
    readonly details: Readonly<Record<string, string | number>> = {},
  ) {
    super(code);
    this.name = 'FinanceError';
  }
}

const DAY_MS = 86_400_000;
const dayToMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export interface RevenueReport {
  readonly groupBy: RevenueGroupBy;
  readonly fromDay: string;
  readonly toDay: string;
  readonly rows: readonly (RevenueRow & { readonly totalFeesTiyin: bigint })[];
  readonly total: {
    readonly courierFeesTiyin: bigint;
    readonly merchantFeesTiyin: bigint;
    readonly platformIncomeTiyin: bigint;
    readonly riskFundTiyin: bigint;
    readonly totalFeesTiyin: bigint;
  };
}

export interface PayoutRequest {
  readonly amountTiyin: bigint;
  readonly recipientKind: RiskFundRecipientKind;
  readonly recipientId: string | null;
  readonly orderId: string | null;
  readonly regionId: string | null;
  readonly reason: string;
}

/** Platform fee reports and the risk fund. Reports only read the money journal. */
export class FinanceService {
  constructor(
    private readonly o: {
      readonly store: CloudFinanceStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  private async requireOn(
    setting: SettingDefinition<boolean>,
    code: 'REPORTS_OFF' | 'PAYOUTS_OFF',
  ): Promise<void> {
    if (!(await this.o.settings.get(setting))) throw new FinanceError(code);
  }

  /** Platform fees by day, region or merchant. The row sums always equal the total. */
  async revenue(p: {
    readonly groupBy: RevenueGroupBy;
    readonly fromDay: string;
    readonly toDay: string;
    readonly regionId?: string;
    readonly organizationId?: string;
  }): Promise<RevenueReport> {
    await this.requireOn(FINANCE_SETTINGS.reportsEnabled, 'REPORTS_OFF');
    const from = dayToMs(p.fromDay);
    const to = dayToMs(p.toDay);
    if (Number.isNaN(from) || Number.isNaN(to) || to < from)
      throw new FinanceError('RANGE_INVALID');
    const maxDays = await this.o.settings.get(FINANCE_SETTINGS.reportMaxRangeDays);
    if ((to - from) / DAY_MS + 1 > maxDays) throw new FinanceError('RANGE_TOO_LONG', { maxDays });
    const found = await this.o.store.revenue(p.groupBy, p);
    const rows = found.map((r) => ({
      ...r,
      totalFeesTiyin: r.courierFeesTiyin + r.merchantFeesTiyin,
    }));
    const sum = (pick: (r: (typeof rows)[number]) => bigint) =>
      rows.reduce((s, r) => s + pick(r), 0n);
    return {
      groupBy: p.groupBy,
      fromDay: p.fromDay,
      toDay: p.toDay,
      rows,
      total: {
        courierFeesTiyin: sum((r) => r.courierFeesTiyin),
        merchantFeesTiyin: sum((r) => r.merchantFeesTiyin),
        platformIncomeTiyin: sum((r) => r.platformIncomeTiyin),
        riskFundTiyin: sum((r) => r.riskFundTiyin),
        totalFeesTiyin: sum((r) => r.totalFeesTiyin),
      },
    };
  }

  async riskFund(): Promise<RiskFundTotals> {
    await this.requireOn(FINANCE_SETTINGS.reportsEnabled, 'REPORTS_OFF');
    return this.o.store.riskFund();
  }

  async listPayouts(p: {
    readonly status?: RiskFundPayoutStatus;
    readonly limit: number;
    readonly offset: number;
  }): Promise<RiskFundPayoutRow[]> {
    await this.requireOn(FINANCE_SETTINGS.reportsEnabled, 'REPORTS_OFF');
    return this.o.store.listPayouts(p);
  }

  /** Asks for a payment out of the fund. No money moves until somebody approves it. */
  async requestPayout(request: PayoutRequest, requestedBy: string): Promise<RiskFundPayoutRow> {
    await this.requireOn(FINANCE_SETTINGS.payoutsEnabled, 'PAYOUTS_OFF');
    const [minChars, maxTiyin] = await Promise.all([
      this.o.settings.get(FINANCE_SETTINGS.reasonMinChars),
      this.o.settings.get(FINANCE_SETTINGS.payoutMaxTiyin),
    ]);
    const reason = request.reason.trim();
    if (reason.length < minChars) throw new FinanceError('REASON_TOO_SHORT', { minChars });
    if (maxTiyin > 0 && request.amountTiyin > BigInt(maxTiyin)) {
      throw new FinanceError('AMOUNT_TOO_LARGE', { maxTiyin });
    }
    return this.o.store.requestPayout({
      ...request,
      reason,
      requestedBy,
      nowMs: this.o.clock.nowMs(),
    });
  }

  /**
   * Approves (the posting is written, the fund goes down) or rejects a request. A request is
   * decided once; the fund cannot go below zero.
   */
  async decidePayout(p: {
    readonly id: string;
    readonly approve: boolean;
    readonly decidedBy: string;
    readonly note: string | null;
  }): Promise<RiskFundPayoutRow> {
    await this.requireOn(FINANCE_SETTINGS.payoutsEnabled, 'PAYOUTS_OFF');
    const existing = await this.o.store.getPayout(p.id);
    if (!existing) throw new FinanceError('NOT_FOUND');
    const [secondPersonRequired, dayOffsetMin] = await Promise.all([
      this.o.settings.get(FINANCE_SETTINGS.secondPersonRequired),
      this.o.settings.get(LEDGER_SETTINGS.dayOffsetMin, { regionId: existing.regionId }),
    ]);
    const nowMs = this.o.clock.nowMs();
    const d = await this.o.store.decidePayout({
      ...p,
      secondPersonRequired,
      businessDay: businessDayOf(nowMs, dayOffsetMin),
      nowMs,
    });
    switch (d.outcome) {
      case 'approved':
      case 'rejected':
        return d.payout;
      case 'not_found':
        throw new FinanceError('NOT_FOUND');
      case 'already_decided':
        throw new FinanceError('ALREADY_DECIDED', { status: d.payout.status });
      case 'same_person':
        throw new FinanceError('SAME_PERSON');
      case 'insufficient_fund':
        throw new FinanceError('INSUFFICIENT_FUND', { balanceTiyin: Number(d.balanceTiyin) });
    }
  }
}
