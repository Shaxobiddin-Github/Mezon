import type { AntifraudFlagRow, CloudAntifraudStore, DeliveryOrderRow } from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsToBigInt } from '@mezon/domain';
import type { SettingsService } from '../settings/settings-service.js';
import { loadAntifraudRules } from './antifraud-settings.js';
import { type FraudFinding, evaluateOrderFraud, isFraudCheckpoint } from './rules.js';

const HOUR_MS = 3_600_000n;
const DAY_MS = 24n * HOUR_MS;

/**
 * Looks at an order when it is placed, refused at the door or cancelled, and writes a journal
 * row for every rule it trips. It never touches the order: a flag is for a person to read.
 * Safe to repeat: one order gets one row per rule.
 */
export class AntifraudService {
  constructor(
    private readonly o: {
      readonly store: CloudAntifraudStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
      /** Told about each newly written flag (a log line, later a notice to an operator). */
      readonly onFlag?: (order: DeliveryOrderRow, finding: FraudFinding) => void;
    },
  ) {}

  async orderMoved(order: DeliveryOrderRow): Promise<FraudFinding[]> {
    if (!isFraudCheckpoint(order.status)) return [];
    const organizationId = order.organizationId as UuidV7;
    const rules = await loadAntifraudRules(this.o.settings, {
      regionId: order.regionId,
      organizationId,
    });
    if (!rules.enabled) return [];

    const nowMs = this.o.clock.nowMs();
    const now = unixMsToBigInt(nowMs);
    const history = await this.o.store.phoneHistory({
      organizationId,
      customerPhone: order.customerPhone,
      orderId: order.id,
      refusalsSinceMs: now - BigInt(rules.doorRefusalsWindowDays) * DAY_MS,
      cancellationsSinceMs: now - BigInt(rules.cancellationsWindowDays) * DAY_MS,
      cancellationReasons: rules.cancellationReasons,
      ordersSinceMs: now - BigInt(rules.ordersPerPhoneWindowHours) * HOUR_MS,
    });
    const findings = evaluateOrderFraud(
      {
        status: order.status,
        paymentMethod: order.paymentMethod,
        payableTiyin: order.goodsTotalTiyin + order.customerDeliveryFeeTiyin,
        ...history,
      },
      rules,
    );
    const written: FraudFinding[] = [];
    for (const finding of findings) {
      const fresh = await this.o.store.addFlag({
        organizationId,
        orderId: order.id,
        rule: finding.rule,
        orderStatus: order.status,
        customerPhone: order.customerPhone,
        customerAccountId: order.customerAccountId,
        observed: finding.observed,
        threshold: finding.threshold,
        nowMs,
      });
      if (fresh) {
        written.push(finding);
        this.o.onFlag?.(order, finding);
      }
    }
    return written;
  }

  async list(
    organizationId: UuidV7,
    filter: Parameters<CloudAntifraudStore['listFlags']>[1],
  ): Promise<AntifraudFlagRow[]> {
    return this.o.store.listFlags(organizationId, filter);
  }
}
