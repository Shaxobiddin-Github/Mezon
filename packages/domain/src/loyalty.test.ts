import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DomainError,
  computeEarnedPoints,
  computeReturnPointReversal,
  maxRedeemablePoints,
  validateLoyaltySettings,
} from './index.js';

describe('C25 loyalty rules', () => {
  it('earns 1 % of the paid amount, rounded down, nothing on zero', () => {
    expect(computeEarnedPoints(20_200_000n, 100)).toBe(202_000n); // 202 000 so'm -> 2 020 so'm
    expect(computeEarnedPoints(99n, 100)).toBe(0n);
    expect(computeEarnedPoints(0n, 100)).toBe(0n);
    expect(computeEarnedPoints(1_000_000n, 0)).toBe(0n);
  });

  it('may spend at most the balance and at most the share of the receipt', () => {
    expect(
      maxRedeemablePoints({
        balanceTiyin: 75_000n,
        dueBeforeBonusTiyin: 1_000_000n,
        maxRedeemBp: 5000,
      }),
    ).toBe(75_000n);
    expect(
      maxRedeemablePoints({
        balanceTiyin: 900_000n,
        dueBeforeBonusTiyin: 1_000_000n,
        maxRedeemBp: 5000,
      }),
    ).toBe(500_000n);
    expect(
      maxRedeemablePoints({
        balanceTiyin: -5n,
        dueBeforeBonusTiyin: 1_000_000n,
        maxRedeemBp: 5000,
      }),
    ).toBe(0n);
  });

  it('settings are bounded', () => {
    expect(() =>
      validateLoyaltySettings({ enabled: true, earnBp: 2500, maxRedeemBp: 100 }),
    ).toThrow(DomainError);
    expect(() =>
      validateLoyaltySettings({ enabled: true, earnBp: 100, maxRedeemBp: 10_001 }),
    ).toThrow(DomainError);
    expect(validateLoyaltySettings({ enabled: true, earnBp: 0, maxRedeemBp: 0 }).enabled).toBe(
      true,
    );
  });

  it('a full return takes back all earned points and gives back all spent ones', () => {
    expect(
      computeReturnPointReversal({
        earnedTiyin: 1_500n,
        redeemedTiyin: 50_000n,
        saleTotalFinalTiyin: 150_000n,
        refundTiyin: 150_000n,
        saleOrderDiscountTiyin: 50_000n,
        returnedOrderDiscountTiyin: 50_000n,
      }),
    ).toEqual({ earnedBackTiyin: 1_500n, redeemedBackTiyin: 50_000n });
  });

  it('partial returns never move more points than the receipt had (property)', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 1n, max: 100_000_000n }),
        fc.bigInt({ min: 0n, max: 100_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        fc.bigInt({ min: 0n, max: 10_000_000n }),
        (earned, redeemed, total, refund, orderDisc, returnedDisc) => {
          const r = computeReturnPointReversal({
            earnedTiyin: earned,
            redeemedTiyin: redeemed,
            saleTotalFinalTiyin: total,
            refundTiyin: refund > total ? total : refund,
            saleOrderDiscountTiyin: orderDisc,
            returnedOrderDiscountTiyin: returnedDisc > orderDisc ? orderDisc : returnedDisc,
          });
          expect(r.earnedBackTiyin >= 0n && r.earnedBackTiyin <= earned).toBe(true);
          expect(r.redeemedBackTiyin >= 0n && r.redeemedBackTiyin <= redeemed).toBe(true);
        },
      ),
    );
  });
});
