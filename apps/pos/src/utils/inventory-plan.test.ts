import { describe, expect, it } from 'vitest';
import { type CountRow, countDiffMilli, planInventoryCount } from './inventory-plan.js';

const row = (patch: Partial<CountRow>): CountRow => ({
  productId: '01960000-0000-7000-8000-000000000001',
  productName: 'Shakar 1 kg',
  unit: 'dona',
  expectedMilli: 10_000n,
  counted: '',
  ...patch,
});

describe('C34 inventory count plan', () => {
  it('sends only counted rows, in milli-units, and counts shortages and surpluses', () => {
    const p = planInventoryCount([
      row({ productId: 'a', counted: '8' }),
      row({ productId: 'b', counted: '' }),
      row({ productId: 'c', counted: '12' }),
      row({ productId: 'd', counted: '10' }),
      row({ productId: 'e', unit: 'kg', expectedMilli: 2_500n, counted: '2,25' }),
    ]);
    expect(p).toEqual({
      ok: true,
      lines: [
        { productId: 'a', countedQty: '8000' },
        { productId: 'c', countedQty: '12000' },
        { productId: 'd', countedQty: '10000' },
        { productId: 'e', countedQty: '2250' },
      ],
      countedRows: 4,
      shortages: 2,
      surpluses: 1,
    });
  });

  it('zero on the shelf is a real count; untracked stock is expected as 0', () => {
    const p = planInventoryCount([
      row({ counted: '0' }),
      row({ productId: 'x', expectedMilli: null, counted: '3' }),
    ]);
    expect(p).toMatchObject({ ok: true, countedRows: 2, shortages: 1, surpluses: 1 });
  });

  it('names the product with a wrong number', () => {
    expect(planInventoryCount([row({ counted: '1.5' })])).toEqual({
      ok: false,
      row: 0,
      productName: 'Shakar 1 kg',
    });
    expect(planInventoryCount([row({ counted: 'abc' })])).toMatchObject({ ok: false });
  });

  it('shows the difference for a row', () => {
    expect(countDiffMilli(row({ counted: '7' }))).toBe(-3_000n);
    expect(countDiffMilli(row({ counted: '' }))).toBeNull();
    expect(countDiffMilli(row({ counted: 'x' }))).toBeNull();
  });
});
