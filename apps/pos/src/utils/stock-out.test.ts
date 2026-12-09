import { describe, expect, it } from 'vitest';
import { planSupplierReturn, planWriteOff } from './stock-out.js';

describe('C37 write-off', () => {
  it('a whole number of pieces, not more than on the shelf', () => {
    expect(planWriteOff({ qty: '2', unit: 'dona', onHandMilli: 5000n })).toEqual({
      ok: true,
      qtyMilli: 2000n,
    });
    expect(planWriteOff({ qty: '1.5', unit: 'dona', onHandMilli: 5000n })).toMatchObject({
      error: 'chiqarish.err.qty',
    });
    expect(planWriteOff({ qty: '0', unit: 'dona', onHandMilli: 5000n })).toMatchObject({
      error: 'chiqarish.err.qty',
    });
    expect(planWriteOff({ qty: '6', unit: 'dona', onHandMilli: 5000n })).toMatchObject({
      error: 'chiqarish.err.more',
    });
    expect(planWriteOff({ qty: '0,25', unit: 'kg', onHandMilli: null })).toEqual({
      ok: true,
      qtyMilli: 250n,
    });
  });
});

describe('C37 supplier return', () => {
  const line = (input: string, returned = 0n) => ({
    receivingLineId: 'l1',
    productName: 'Un',
    unit: 'dona' as const,
    qty: 10_000n,
    returnedQty: returned,
    input,
  });

  it('only typed lines, each within what is left', () => {
    expect(planSupplierReturn([line('3'), { ...line(''), receivingLineId: 'l2' }])).toEqual({
      ok: true,
      items: [{ receivingLineId: 'l1', qty: '3000' }],
    });
    expect(planSupplierReturn([line('8', 3_000n)])).toEqual({
      ok: false,
      error: 'chiqarish.err.more',
      productName: 'Un',
    });
    expect(planSupplierReturn([line('')])).toEqual({ ok: false, error: 'chiqarish.err.none' });
  });
});
