import { describe, expect, it } from 'vitest';
import { type PromoForm, percentToBp, promoRequest, promoRunning } from './promo-form.js';

const P = '01960000-0000-7000-8000-000000000001';
const form = (patch: Partial<PromoForm>): PromoForm => ({
  name: 'Juma',
  type: 'percent',
  scope: 'product',
  productId: P,
  categoryId: null,
  percent: '10',
  amount: '',
  buyQty: '2',
  freeQty: '1',
  startDate: '2026-12-05',
  endDate: '',
  ...patch,
});

describe('C38 promotion form', () => {
  it('percent for one product, from the start of the local day, no end', () => {
    const r = promoRequest(form({}));
    expect(r).toMatchObject({
      ok: true,
      body: {
        type: 'percent',
        scope: 'product',
        targetProductId: P,
        targetCategoryId: null,
        discountPercentBp: 1000,
        discountAmount: null,
        buyQty: null,
        freeQty: null,
        endsAtMs: null,
      },
    });
    if (r.ok) expect(r.body.startsAtMs).toBe(String(new Date(2026, 11, 5).getTime()));
  });

  it('fixed amount in tiyin; N+M as whole numbers; the end date runs through that day', () => {
    expect(promoRequest(form({ type: 'fixed_amount', amount: '5 000' }))).toMatchObject({
      ok: true,
      body: { discountAmount: '500000', discountPercentBp: null },
    });
    const r = promoRequest(
      form({ type: 'buy_x_get_y', scope: 'all', productId: null, endDate: '2026-12-07' }),
    );
    expect(r).toMatchObject({
      ok: true,
      body: { buyQty: 2, freeQty: 1, targetProductId: null, scope: 'all' },
    });
    if (r.ok) expect(r.body.endsAtMs).toBe(String(new Date(2026, 11, 8).getTime()));
  });

  it('names the wrong field', () => {
    expect(promoRequest(form({ name: ' ' }))).toMatchObject({ error: 'aksiya.err.name' });
    expect(promoRequest(form({ productId: null }))).toMatchObject({ error: 'aksiya.err.target' });
    expect(promoRequest(form({ scope: 'category' }))).toMatchObject({
      error: 'aksiya.err.target',
    });
    expect(promoRequest(form({ percent: '120' }))).toMatchObject({ error: 'aksiya.err.percent' });
    expect(promoRequest(form({ type: 'fixed_amount', amount: '0' }))).toMatchObject({
      error: 'aksiya.err.amount',
    });
    expect(promoRequest(form({ type: 'buy_x_get_y', freeQty: '0' }))).toMatchObject({
      error: 'aksiya.err.qty',
    });
    expect(promoRequest(form({ endDate: '2026-12-01' }))).toMatchObject({
      error: 'aksiya.err.dates',
    });
  });

  it('percent text to basis points', () => {
    expect(percentToBp('7,5')).toBe(750);
    expect(percentToBp('100')).toBe(10_000);
    expect(percentToBp('0')).toBeNull();
    expect(percentToBp('1.234')).toBeNull();
  });

  it('running = active and inside the dates', () => {
    const p = { isActive: true, startsAtMs: '1000', endsAtMs: '2000' };
    expect(promoRunning(p, 1500)).toBe(true);
    expect(promoRunning(p, 2000)).toBe(false);
    expect(promoRunning({ ...p, isActive: false }, 1500)).toBe(false);
    expect(promoRunning({ ...p, endsAtMs: null }, 99_999)).toBe(true);
  });
});
