import type {
  CloudDispatchStore,
  CloudLedgerStore,
  DeliveryOrderRow,
  LedgerLine,
} from '@mezon/db-cloud';
import type { UnixMs, UuidV7 } from '@mezon/domain';
import type { SettingsService } from '../settings/settings-service.js';
import { type NoCourierRules, loadNoCourierRules } from './dispatch-settings.js';
import { businessDayOf, loadLedgerRules } from './ledger.js';
import { DeliveryOrderError, type DeliveryOrderService } from './order-service.js';

/**
 * Where a search that found nobody stands (specification 6.2):
 * `searching` the ladder is still in its first minutes; `dispatcher` the order is red on the
 * dispatcher's screen; `customer_choice` the customer is asked what to do; `auto_cancel` the
 * time is up.
 */
export type NoCourierStage = 'searching' | 'dispatcher' | 'customer_choice' | 'auto_cancel';

/** Pure: the stage of a search that started at `startedAtMs`, by the clock alone. */
export function noCourierStage(
  startedAtMs: bigint,
  nowMs: bigint,
  rules: Pick<NoCourierRules, 'dispatcherAlertSec' | 'customerChoiceSec' | 'autoCancelSec'>,
): NoCourierStage {
  const waitedSec = (nowMs - startedAtMs) / 1000n;
  if (rules.autoCancelSec > 0 && waitedSec >= BigInt(rules.autoCancelSec)) return 'auto_cancel';
  if (waitedSec >= BigInt(rules.customerChoiceSec)) return 'customer_choice';
  if (waitedSec >= BigInt(rules.dispatcherAlertSec)) return 'dispatcher';
  return 'searching';
}

/**
 * The fund's payment to a merchant whose prepared order was cancelled because nobody came for
 * it. Pure; empty when nothing is due.
 */
export function noCourierCompensationLines(
  order: Pick<DeliveryOrderRow, 'organizationId' | 'kind' | 'goodsTotalTiyin'>,
  wasPrepared: boolean,
  rules: Pick<NoCourierRules, 'compensationBp' | 'compensationKinds'>,
): LedgerLine[] {
  if (!wasPrepared || !rules.compensationKinds.includes(order.kind)) return [];
  const amount = (order.goodsTotalTiyin * BigInt(rules.compensationBp)) / 10_000n;
  if (amount <= 0n) return [];
  return [
    { account: 'risk_fund', ownerId: null, amountTiyin: -amount, memo: 'no_courier_compensation' },
    {
      account: 'merchant_account',
      ownerId: order.organizationId,
      amountTiyin: amount,
      memo: 'no_courier_compensation',
    },
  ];
}

/** The statuses in which the merchant has already spent work and goods on the order. */
const PREPARED = new Set(['preparing', 'ready']);

export class NoCourierService {
  constructor(
    private readonly o: {
      readonly dispatches: CloudDispatchStore;
      readonly orders: DeliveryOrderService;
      readonly ledger: CloudLedgerStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  /**
   * Cancels the orders nobody took within the limit, and pays the merchant the fund's share
   * for a prepared one. Called by a timer; safe to repeat: a cancelled order's search is over,
   * and the compensation has its own posting key. Returns the cancelled orders.
   */
  async cancelUnserved(limit = 100): Promise<DeliveryOrderRow[]> {
    const nowMs = this.o.clock.nowMs();
    const cancelled: DeliveryOrderRow[] = [];
    for (const search of await this.o.dispatches.listUnserved(nowMs, limit)) {
      const organizationId = search.orderOrganizationId as UuidV7;
      const order = await this.o.orders.get(organizationId, search.orderId);
      if (!order) continue;
      const context = { regionId: order.regionId, organizationId };
      const rules = await loadNoCourierRules(this.o.settings, context);
      if (noCourierStage(search.startedAtMs, BigInt(nowMs), rules) !== 'auto_cancel') continue;
      let moved: DeliveryOrderRow;
      try {
        moved = await this.o.orders.move({
          organizationId,
          orderId: order.id,
          to: 'cancelled',
          actor: { kind: 'system', id: null },
          cancelReason: rules.cancelReason,
        });
      } catch (err) {
        // Taken, delivered or cancelled a moment ago: nothing to do here.
        if (err instanceof DeliveryOrderError) continue;
        throw err;
      }
      cancelled.push(moved);
      const lines = noCourierCompensationLines(order, PREPARED.has(order.status), rules);
      if (lines.length > 0) {
        const { dayOffsetMin } = await loadLedgerRules(this.o.settings, context);
        await this.o.ledger.post(
          {
            postingKey: `order:${order.id}:no_courier_compensation`,
            orderId: order.id,
            businessDay: businessDayOf(nowMs, dayOffsetMin),
            occurredAtMs: nowMs,
            lines,
          },
          nowMs,
        );
      }
    }
    return cancelled;
  }
}
