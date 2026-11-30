import { DomainError } from './errors.js';

/**
 * C25 loyalty (bonus points). One point is one so'm, kept in tiyin like money. A shop earns the
 * customer `earnBp` basis points of what was really paid (not the debt, not the points), and lets
 * at most `maxRedeemBp` of a receipt be paid with points. Spent points are an order discount, so
 * returns refund them pro rata exactly like any other order discount.
 */
export const LOYALTY_ENTRY_TYPES = [
  'earn',
  'redeem',
  'void_reverse',
  'return_reverse',
  'adjust',
] as const;
export type LoyaltyEntryType = (typeof LOYALTY_ENTRY_TYPES)[number];

export interface LoyaltySettings {
  readonly enabled: boolean;
  /** Earned share of the paid amount, basis points (100 = 1 %). 0..2000. */
  readonly earnBp: number;
  /** Largest share of a receipt payable with points, basis points (5000 = 50 %). 0..10000. */
  readonly maxRedeemBp: number;
}

export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: false,
  earnBp: 100,
  maxRedeemBp: 5000,
};

/** Integer check without floats: BigInt() refuses a fractional or non-finite number. */
function isWholeNumber(v: number): boolean {
  try {
    BigInt(v);
    return true;
  } catch {
    return false;
  }
}

export function validateLoyaltySettings(s: LoyaltySettings): LoyaltySettings {
  if (!isWholeNumber(s.earnBp) || s.earnBp < 0 || s.earnBp > 2000) {
    throw new DomainError('VALIDATION_ERROR', 'earnBp must be an integer 0..2000 (0-20 %)');
  }
  if (!isWholeNumber(s.maxRedeemBp) || s.maxRedeemBp < 0 || s.maxRedeemBp > 10_000) {
    throw new DomainError('VALIDATION_ERROR', 'maxRedeemBp must be an integer 0..10000');
  }
  return s;
}

/** Points earned on a receipt: `earnBp` of the money really paid, rounded down. */
export function computeEarnedPoints(paidTiyin: bigint, earnBp: number): bigint {
  if (paidTiyin <= 0n || earnBp <= 0) return 0n;
  return (paidTiyin * BigInt(earnBp)) / 10_000n;
}

/**
 * The most points a receipt may use: the customer's balance, capped by `maxRedeemBp` of the
 * amount due before points. Never negative.
 */
export function maxRedeemablePoints(params: {
  readonly balanceTiyin: bigint;
  readonly dueBeforeBonusTiyin: bigint;
  readonly maxRedeemBp: number;
}): bigint {
  if (params.balanceTiyin <= 0n || params.dueBeforeBonusTiyin <= 0n) return 0n;
  const cap = (params.dueBeforeBonusTiyin * BigInt(params.maxRedeemBp)) / 10_000n;
  return params.balanceTiyin < cap ? params.balanceTiyin : cap;
}

/**
 * Points to take back / give back when part of a receipt is returned:
 * - earned points shrink by the refunded share of the money paid (rounded down, never above what
 *   was earned);
 * - spent points come back by the returned lines' share of the bonus part of the order discount.
 */
export function computeReturnPointReversal(params: {
  readonly earnedTiyin: bigint;
  readonly redeemedTiyin: bigint;
  readonly saleTotalFinalTiyin: bigint;
  readonly refundTiyin: bigint;
  readonly saleOrderDiscountTiyin: bigint;
  readonly returnedOrderDiscountTiyin: bigint;
}): { readonly earnedBackTiyin: bigint; readonly redeemedBackTiyin: bigint } {
  let earnedBack = 0n;
  if (params.earnedTiyin > 0n && params.saleTotalFinalTiyin > 0n && params.refundTiyin > 0n) {
    earnedBack = (params.earnedTiyin * params.refundTiyin) / params.saleTotalFinalTiyin;
    if (earnedBack > params.earnedTiyin) earnedBack = params.earnedTiyin;
  }
  let redeemedBack = 0n;
  if (
    params.redeemedTiyin > 0n &&
    params.saleOrderDiscountTiyin > 0n &&
    params.returnedOrderDiscountTiyin > 0n
  ) {
    redeemedBack =
      (params.redeemedTiyin * params.returnedOrderDiscountTiyin) / params.saleOrderDiscountTiyin;
    if (redeemedBack > params.redeemedTiyin) redeemedBack = params.redeemedTiyin;
  }
  return { earnedBackTiyin: earnedBack, redeemedBackTiyin: redeemedBack };
}
