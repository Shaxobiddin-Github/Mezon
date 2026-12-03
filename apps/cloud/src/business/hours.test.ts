import type { BranchHoursDto } from '@mezon/contracts';
import { describe, expect, it } from 'vitest';
import { isOpenAt, localMoment } from './hours.js';

const TZ = 'Asia/Tashkent'; // UTC+5, no daylight saving
/** Local wall-clock time in Tashkent to epoch ms. */
const at = (iso: string) => Date.parse(`${iso}:00+05:00`);

describe('@mezon/cloud - branch working hours', () => {
  it('reads the wall clock in the branch timezone', () => {
    // 2026-12-07 is a Monday.
    expect(localMoment(at('2026-12-07T00:30'), TZ)).toEqual({
      date: '2026-12-07',
      weekday: 1,
      minuteOfDay: 30,
    });
    expect(localMoment(Date.parse('2026-12-06T20:00:00Z'), TZ).date).toBe('2026-12-07');
  });

  const weekdays: BranchHoursDto = {
    weekly: [
      // Monday 09:00–13:00 and 14:00–18:00 (a lunch break is two intervals).
      { weekday: 1, startMinute: 540, durationMinutes: 240, serviceType: null },
      { weekday: 1, startMinute: 840, durationMinutes: 240, serviceType: null },
      // Saturday 22:00 for 4 hours: runs into Sunday 02:00.
      { weekday: 6, startMinute: 1320, durationMinutes: 240, serviceType: null },
      // Delivery on Monday only 10:00–12:00.
      { weekday: 1, startMinute: 600, durationMinutes: 120, serviceType: 'delivery' },
    ],
    special: [
      // Closed all day.
      { date: '2026-12-14', intervals: [], serviceType: null },
      // Holiday evening only.
      {
        date: '2026-12-21',
        intervals: [{ startMinute: 1080, durationMinutes: 120 }],
        serviceType: null,
      },
    ],
  };
  const open = (iso: string, serviceType?: 'delivery' | 'pickup') =>
    isOpenAt(weekdays, { atMs: at(iso), timezone: TZ, serviceType });

  it('follows the weekly schedule, including the break', () => {
    expect(open('2026-12-07T08:59')).toBe(false);
    expect(open('2026-12-07T09:00')).toBe(true);
    expect(open('2026-12-07T13:00')).toBe(false);
    expect(open('2026-12-07T14:00')).toBe(true);
    expect(open('2026-12-07T18:00')).toBe(false);
    expect(open('2026-12-08T10:00')).toBe(false);
  });

  it('keeps a shift open past midnight', () => {
    expect(open('2026-12-12T21:59')).toBe(false);
    expect(open('2026-12-12T23:00')).toBe(true);
    expect(open('2026-12-13T01:59')).toBe(true);
    expect(open('2026-12-13T02:00')).toBe(false);
  });

  it('lets a special day replace the weekly schedule', () => {
    expect(open('2026-12-14T10:00')).toBe(false);
    expect(open('2026-12-21T10:00')).toBe(false);
    expect(open('2026-12-21T18:30')).toBe(true);
  });

  it('uses service-specific hours when they exist, the general ones otherwise', () => {
    expect(open('2026-12-07T09:30', 'delivery')).toBe(false);
    expect(open('2026-12-07T10:30', 'delivery')).toBe(true);
    expect(open('2026-12-07T09:30', 'pickup')).toBe(true);
    expect(open('2026-12-07T15:00', 'delivery')).toBe(false);
  });

  it('is closed with an empty schedule', () => {
    expect(
      isOpenAt({ weekly: [], special: [] }, { atMs: at('2026-12-07T12:00'), timezone: TZ }),
    ).toBe(false);
  });
});
