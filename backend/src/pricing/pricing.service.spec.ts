import { computeDeliveryPrice, isNightHour } from './pricing.service';

describe('PricingService Variant B Formula', () => {
  const baseRule = {
    baseDistanceKm: 5.0,
    basePriceUzs: 5000,
    pricePerExtraKmUzs: 1500,
    nightFeeUzs: 2000,
    nightStartHour: 22,
    nightEndHour: 6,
    surgeMultiplier: 1.0,
    serviceFeeUzs: 0,
  };

  it('charges 5,000 UZS for distances <= 5 km', () => {
    const dayTime = new Date(2026, 5, 1, 14, 0, 0);
    expect(computeDeliveryPrice(800, baseRule, dayTime).deliveryFeeUzs).toBe(5000);
    expect(computeDeliveryPrice(3200, baseRule, dayTime).deliveryFeeUzs).toBe(5000);
    expect(computeDeliveryPrice(5000, baseRule, dayTime).deliveryFeeUzs).toBe(5000);
  });

  it('adds 1,500 UZS per extra km rounded up above 5 km', () => {
    const dayTime = new Date(2026, 5, 1, 14, 0, 0);
    // 6.2 km -> extra 1.2 km -> ceil(1.2) = 2 km -> 5000 + 2*1500 = 8000
    expect(computeDeliveryPrice(6200, baseRule, dayTime).deliveryFeeUzs).toBe(8000);
    // 5.1 km -> extra 0.1 km -> ceil = 1 km -> 5000 + 1500 = 6500
    expect(computeDeliveryPrice(5100, baseRule, dayTime).deliveryFeeUzs).toBe(6500);
  });

  it('applies night fee during wrap-around night hours and rounds surge to 500 UZS', () => {
    expect(isNightHour(23, 22, 6)).toBe(true);
    expect(isNightHour(3, 22, 6)).toBe(true);
    expect(isNightHour(15, 22, 6)).toBe(false);

    const nightTime = new Date(2026, 5, 1, 23, 30, 0);
    const surgeRule = { ...baseRule, surgeMultiplier: 1.2 };
    // (5000 + 2000) * 1.2 = 8400 -> rounded to nearest 500 = 8500
    const res = computeDeliveryPrice(2500, surgeRule, nightTime);
    expect(res.nightFeeAppliedUzs).toBe(2000);
    expect(res.deliveryFeeUzs).toBe(8500);
  });
});
