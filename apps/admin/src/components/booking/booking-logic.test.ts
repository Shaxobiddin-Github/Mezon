import type { BookingDto } from '@mezon/contracts';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  byResource,
  clock,
  dateOf,
  dayHoursText,
  dayStartMs,
  parseDates,
  parseDayHours,
  rememberBooking,
  weekdayOf,
} from './booking-logic.js';

describe('booking helpers (Tashkent time)', () => {
  it('dates, weekdays and clock times', () => {
    const d = dayStartMs('2026-12-07');
    expect(dateOf(d)).toBe('2026-12-07');
    expect(dateOf(d - 1)).toBe('2026-12-06');
    expect(weekdayOf('2026-12-07')).toBe(0);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(clock(d + 9.5 * 3_600_000)).toBe('09:30');
  });

  it('reads the hours staff type and writes them back', () => {
    expect(parseDayHours('14:00-18:00, 9:00-13:00')).toEqual([
      [540, 780],
      [840, 1080],
    ]);
    expect(parseDayHours('')).toEqual([]);
    expect(parseDayHours('10:00-24:00')).toEqual([[600, 1440]]);
    expect(parseDayHours('9:00-12:00, 11:00-13:00')).toBeNull();
    expect(parseDayHours('18:00-9:00')).toBeNull();
    expect(parseDayHours('nonushta')).toBeNull();
    expect(
      dayHoursText([
        [540, 780],
        [840, 1080],
      ]),
    ).toBe('09:00-13:00, 14:00-18:00');
    expect(parseDates('2027-01-01, 2026-12-31 2026-12-31')).toEqual(['2026-12-31', '2027-01-01']);
    expect(parseDates('31.12')).toBeNull();
  });

  it('groups a day by master with cancelled ones last; keeps recent links', () => {
    const b = (id: string, r: string, at: number, status: BookingDto['status'] = 'confirmed') =>
      ({ id, resourceId: r, startsAtMs: String(at), status }) as BookingDto;
    const g = byResource([
      b('1', 'a', 30),
      b('2', 'a', 10, 'cancelled'),
      b('3', 'a', 20),
      b('4', 'z', 5),
    ]);
    expect(g.get('a')?.map((x) => x.id)).toEqual(['3', '1', '2']);
    expect(g.get('z')?.map((x) => x.id)).toEqual(['4']);
    const old = { id: 'o', path: '/o', startsAtMs: '0', serviceName: 'x' };
    const now = 10 * 86_400_000;
    expect(
      rememberBooking([old], { ...old, id: 'n', startsAtMs: String(now) }, now).map((x) => x.id),
    ).toEqual(['n']);
  });
});
