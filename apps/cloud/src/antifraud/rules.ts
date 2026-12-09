import type { DeliveryOrderStatus, DeliveryPaymentMethod } from '@mezon/db-cloud';

/**
 * Anti-fraud rules (specification section 12.11). Pure: the same facts and thresholds always
 * give the same findings. A finding is only a flag for a person to look at; nothing here blocks
 * an order, a customer or a merchant.
 */
export const FRAUD_RULES = [
  'door_refusals',
  'cancellations',
  'orders_per_phone',
  'new_account_cash_limit',
] as const;
export type FraudRule = (typeof FRAUD_RULES)[number];

/** What is known about the order and about earlier orders of the same phone. */
export interface OrderFraudFacts {
  readonly status: DeliveryOrderStatus;
  readonly paymentMethod: DeliveryPaymentMethod;
  /** Goods plus the delivery fee the customer pays. */
  readonly payableTiyin: bigint;
  /** Orders of this phone refused at the door within the window, this order included. */
  readonly doorRefusals: number;
  /** Orders of this phone cancelled for a counted reason within the window, this one included. */
  readonly cancellations: number;
  /** Orders this phone placed within the window, this order included. */
  readonly ordersPlaced: number;
  /** Other orders of this phone that reached the customer, at any time. */
  readonly deliveredBefore: number;
}

/** A threshold of 0 switches its rule off. */
export interface FraudThresholds {
  readonly doorRefusals: number;
  readonly cancellations: number;
  readonly ordersPerPhone: number;
  /** A customer with fewer delivered orders than this counts as new. */
  readonly newAccountMinDelivered: number;
  /** The most a new customer may order with cash before the order is flagged. */
  readonly newAccountCashLimitTiyin: bigint;
}

export interface FraudFinding {
  readonly rule: FraudRule;
  readonly observed: bigint;
  readonly threshold: bigint;
}

/** The statuses at which an order is looked at; the rest add no new fact. */
export function isFraudCheckpoint(status: DeliveryOrderStatus): boolean {
  return status === 'new' || status === 'returned' || status === 'cancelled';
}

export function evaluateOrderFraud(facts: OrderFraudFacts, t: FraudThresholds): FraudFinding[] {
  const found: FraudFinding[] = [];
  const reached = (rule: FraudRule, observed: number, threshold: number) => {
    if (threshold > 0 && observed >= threshold) {
      found.push({ rule, observed: BigInt(observed), threshold: BigInt(threshold) });
    }
  };
  const placed = facts.status === 'new';

  // A refusal counts when it happens, and again warns the merchant on the phone's next order.
  if (placed || facts.status === 'returned') {
    reached('door_refusals', facts.doorRefusals, t.doorRefusals);
  }
  if (placed || facts.status === 'cancelled') {
    reached('cancellations', facts.cancellations, t.cancellations);
  }
  if (placed) {
    reached('orders_per_phone', facts.ordersPlaced, t.ordersPerPhone);
    if (
      facts.paymentMethod === 'cash' &&
      t.newAccountCashLimitTiyin > 0n &&
      facts.deliveredBefore < t.newAccountMinDelivered &&
      facts.payableTiyin > t.newAccountCashLimitTiyin
    ) {
      found.push({
        rule: 'new_account_cash_limit',
        observed: facts.payableTiyin,
        threshold: t.newAccountCashLimitTiyin,
      });
    }
  }
  return found;
}
