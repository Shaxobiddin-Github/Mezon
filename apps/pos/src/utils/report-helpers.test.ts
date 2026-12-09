import { describe, expect, it } from 'vitest';
import { auditEventLabel, localBusinessDate, methodKey, monthStart } from './report-helpers.js';

describe('C36 report helpers', () => {
  it('business dates are local, not UTC', () => {
    // 00:30 local on 5 Dec is still 4 Dec in UTC for UTC+5; the shop means 5 Dec.
    expect(localBusinessDate(new Date(2026, 11, 5, 0, 30))).toBe('2026-12-05');
    expect(localBusinessDate(new Date(2026, 0, 9))).toBe('2026-01-09');
  });

  it('month start, also across a year', () => {
    expect(monthStart(new Date(2026, 11, 20))).toBe('2026-12-01');
    expect(monthStart(new Date(2026, 0, 20), 1)).toBe('2025-12-01');
  });

  it('debt and advance have their own labels', () => {
    expect(methodKey('cash')).toBe('payment.method.cash');
    expect(methodKey('debt')).toBe('reports.method.debt');
    expect(methodKey('advance')).toBe('reports.method.advance');
  });

  it('audit event names read as words', () => {
    expect(auditEventLabel('sale.void_requested')).toBe('sale void requested');
  });
});
