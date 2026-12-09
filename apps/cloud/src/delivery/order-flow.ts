import type { DeliveryOrderRow } from '@mezon/db-cloud';
import type { AntifraudService } from '../antifraud/antifraud-service.js';
import type { SettingsService } from '../settings/settings-service.js';
import type { DispatchService } from './dispatch-service.js';
import { DISPATCH_SETTINGS } from './dispatch-settings.js';
import type { LedgerService } from './ledger.js';

/**
 * What follows a placed order and each of its moves: the courier search starts or ends, and the
 * money of the move lands in the cash journal, and the anti-fraud rules look at the order. The move itself is already committed, so a
 * failure here never undoes it: it is reported and the other steps still run. Every step is
 * safe to repeat.
 */
export function createOrderFlow(o: {
  readonly dispatch: DispatchService;
  readonly ledger: LedgerService;
  readonly settings: SettingsService;
  /** Flags only; absent in set-ups that do not check for fraud. */
  readonly antifraud?: Pick<AntifraudService, 'orderMoved'>;
  readonly onError: (
    err: unknown,
    step: 'dispatch' | 'ledger' | 'antifraud',
    order: DeliveryOrderRow,
  ) => void;
}): (order: DeliveryOrderRow) => Promise<void> {
  return async (order) => {
    try {
      const byKind = await o.settings.get(DISPATCH_SETTINGS.startStatusByKind, {
        regionId: order.regionId,
        organizationId: order.organizationId,
      });
      const startAt = byKind[order.kind] ?? byKind.default ?? 'accepted';
      // An order that already has a courier needs no search.
      if (order.status === startAt && order.courierKind === null) await o.dispatch.start(order);
      await o.dispatch.orderMoved(order);
    } catch (err) {
      o.onError(err, 'dispatch', order);
    }
    try {
      await o.ledger.orderMoved(order);
    } catch (err) {
      o.onError(err, 'ledger', order);
    }
    try {
      await o.antifraud?.orderMoved(order);
    } catch (err) {
      o.onError(err, 'antifraud', order);
    }
  };
}
