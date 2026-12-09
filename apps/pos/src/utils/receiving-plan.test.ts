import { describe, expect, it } from 'vitest';
import { type ReceivingRow, planReceiving, rowTotalTiyin } from './receiving-plan.js';

const row = (patch: Partial<ReceivingRow>): ReceivingRow => ({
  productId: '01960000-0000-7000-8000-000000000001',
  productName: 'Un 1 kg',
  unit: 'dona',
  qty: '10',
  cost: '12 000',
  costMode: 'unit',
  costUnknown: false,
  expiry: '',
  ...patch,
});

describe('C33 receiving plan', () => {
  it('unit price × qty, in tiyin, through bigint only', () => {
    const p = planReceiving([row({})]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.lines[0]?.line).toMatchObject({
      qty: '10000',
      costUnknown: false,
      totalCostValue: '12000000',
      expiryDateMs: null,
    });
    expect(p.knownTotal).toBe(12_000_000n);
  });

  it('a whole-row price is taken as is; weight goods keep grams', () => {
    const p = planReceiving([
      row({ qty: '3', cost: '50000', costMode: 'total' }),
      row({ unit: 'kg', qty: '2,5', cost: '18000.50' }),
    ]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.lines[0]?.line.totalCostValue).toBe('5000000');
    expect(p.lines[1]?.line.qty).toBe('2500');
    // 2.5 × 18 000.50 = 45 001.25 so'm
    expect(p.lines[1]?.line.totalCostValue).toBe('4500125');
    expect(p.knownTotal).toBe(5_000_000n + 4_500_125n);
  });

  it('rounds a unit price × weight half-up to the tiyin', () => {
    // 0.333 kg × 1.00 so'm = 33.3 tiyin → 33
    expect(rowTotalTiyin(333n, 100n, 'unit')).toBe(33n);
    // 0.335 kg × 1.00 so'm = 33.5 tiyin → 34
    expect(rowTotalTiyin(335n, 100n, 'unit')).toBe(34n);
  });

  it('"price not known yet" sends no cost and adds nothing to the total', () => {
    const p = planReceiving([row({ costUnknown: true, cost: 'abc' })]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.lines[0]?.line).toMatchObject({ costUnknown: true, totalCostValue: null });
    expect(p.knownTotal).toBe(0n);
  });

  it('names the wrong row and field', () => {
    expect(planReceiving([row({}), row({ qty: '1.5' })])).toEqual({
      ok: false,
      row: 1,
      error: 'kirim.err.qty',
    });
    expect(planReceiving([row({ qty: '0' })])).toMatchObject({ error: 'kirim.err.qty' });
    expect(planReceiving([row({ cost: '' })])).toMatchObject({ error: 'kirim.err.cost' });
    expect(planReceiving([row({ cost: '-5' })])).toMatchObject({ error: 'kirim.err.cost' });
    expect(planReceiving([row({ expiry: '2027-02-30' })])).toMatchObject({
      error: 'kirim.err.expiry',
    });
  });

  it('expiry is the end of that local day', () => {
    const p = planReceiving([row({ expiry: '2027-03-01' })]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const ms = Number(p.lines[0]?.line.expiryDateMs);
    const d = new Date(ms);
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2027, 2, 1, 23]);
  });
});
