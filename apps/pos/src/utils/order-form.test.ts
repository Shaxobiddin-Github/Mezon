import { describe, expect, it } from 'vitest';
import { orderRequest, paymentRow } from './order-form.js';

const P = '01960000-0000-7000-8000-000000000001';
const base = {
  customerName: 'Dilnoza',
  customerPhone: '',
  dueDate: '',
  note: '',
  rows: [{ productId: P, productName: 'Tort', unit: 'dona' as const, qty: '2' }],
};

describe('C39 order form', () => {
  it('builds a confirmed catalog order in milli-units', () => {
    expect(orderRequest(base)).toEqual({
      ok: true,
      body: {
        customerName: 'Dilnoza',
        dueAtMs: null,
        note: null,
        confirmImmediately: true,
        lines: [{ kind: 'catalog', productId: P, qty: '2000' }],
      },
    });
  });

  it('phone and due date (end of that local day) when given', () => {
    const r = orderRequest({ ...base, customerPhone: '+998 90 111 22 33', dueDate: '2026-12-31' });
    expect(r).toMatchObject({ ok: true, body: { customerPhone: '+998 90 111 22 33' } });
    if (r.ok) {
      const d = new Date(Number(r.body.dueAtMs));
      expect([d.getMonth(), d.getDate(), d.getHours()]).toEqual([11, 31, 23]);
    }
  });

  it('names the wrong field', () => {
    expect(orderRequest({ ...base, customerName: ' ' })).toMatchObject({
      error: 'buyurtma.err.customer',
    });
    expect(orderRequest({ ...base, rows: [] })).toMatchObject({ error: 'buyurtma.err.empty' });
    expect(orderRequest({ ...base, rows: [{ ...base.rows[0], qty: '1.5' }] })).toMatchObject({
      error: 'buyurtma.err.qty',
      productName: 'Tort',
    });
    expect(orderRequest({ ...base, dueDate: '2026-02-30' })).toMatchObject({
      error: 'buyurtma.err.due',
    });
  });

  it('payment rows: cash carries tendered; never above what is left', () => {
    expect(paymentRow('cash', '50 000', 10_000_000n)).toEqual({
      ok: true,
      tiyin: 5_000_000n,
      row: { method: 'cash', tenderedAmount: '5000000', amount: '5000000' },
    });
    expect(paymentRow('card', '100000', 10_000_000n)).toMatchObject({
      ok: true,
      row: { method: 'card', amount: '10000000' },
    });
    expect(paymentRow('card', '100001', 10_000_000n)).toEqual({
      ok: false,
      error: 'buyurtma.err.amount',
    });
    expect(paymentRow('cash', '0', 10_000_000n)).toMatchObject({ ok: false });
  });
});
