import { describe, expect, it } from 'vitest';
import {
  freeStarts,
  slotFree,
  tashkentDate,
  tashkentDayStartMs,
  tashkentWeekday,
} from './booking-slots.js';

const day = tashkentDayStartMs('2026-12-07') ?? 0; // a Monday
const min = (m: number) => day + m * 60_000;
const res = (over: Partial<Parameters<typeof slotFree>[0]> = {}) => ({
  id: 'r',
  capacity: 1,
  weeklyHours: [
    [
      [540, 720],
      [780, 840],
    ],
    [],
    [],
    [],
    [],
    [],
    [],
  ] as [number, number][][],
  daysOff: [] as string[],
  ...over,
});

describe('booking free times (Tashkent days)', () => {
  it('reads Tashkent dates and weekdays', () => {
    expect(tashkentDate(day)).toBe('2026-12-07');
    expect(tashkentDate(day - 1)).toBe('2026-12-06');
    expect(tashkentWeekday(day)).toBe(0);
    expect(tashkentDayStartMs('2026-02-30')).toBeNull();
  });

  it('steps through each working interval, leaves room for the buffer, skips busy and past', () => {
    const starts = freeStarts({
      resource: res(),
      busy: [{ startMs: min(600), busyUntilMs: min(640) }],
      date: '2026-12-07',
      durationMin: 30,
      bufferMin: 15,
      stepMin: 30,
      notBeforeMs: min(560),
    }).map((s) => (s - day) / 60_000);
    // 9:00 is before notBefore; 9:30 would run into the 10:00 booking (ends 10:15 with buffer).
    expect(starts).toEqual([660, 780]);
  });

  it('a day off or another weekday has nothing; capacity lets bookings overlap', () => {
    const base = {
      busy: [{ startMs: min(540), busyUntilMs: min(600) }],
      durationMin: 60,
      bufferMin: 0,
      stepMin: 60,
      notBeforeMs: 0,
    };
    expect(
      freeStarts({ ...base, resource: res({ daysOff: ['2026-12-07'] }), date: '2026-12-07' }),
    ).toEqual([]);
    expect(freeStarts({ ...base, resource: res(), date: '2026-12-08' })).toEqual([]);
    expect(slotFree(res(), base.busy, min(540), min(600))).toBe(false);
    expect(slotFree(res({ capacity: 2 }), base.busy, min(540), min(600))).toBe(true);
    expect(slotFree(res({ capacity: 2 }), base.busy, min(700), min(760))).toBe(false); // over 12:00
  });
});
