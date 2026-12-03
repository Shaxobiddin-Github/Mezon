import { describe, expect, it } from 'vitest';
import {
  BranchHoursSchema,
  SaveBusinessTypeRequestSchema,
  type WeeklyHoursEntryDto,
  weeklyHoursOverlap,
} from './business.js';

function entry(
  weekday: number,
  startMinute: number,
  durationMinutes: number,
  serviceType: WeeklyHoursEntryDto['serviceType'] = null,
): WeeklyHoursEntryDto {
  return { weekday, startMinute, durationMinutes, serviceType };
}

describe('@mezon/contracts - business core', () => {
  it('stores a shift past midnight as one interval', () => {
    // 22:00 for 4 hours = until 02:00 next day.
    const parsed = BranchHoursSchema.safeParse({ weekly: [entry(5, 22 * 60, 240)], special: [] });
    expect(parsed.success).toBe(true);
  });

  it('expresses a lunch break as two intervals', () => {
    const weekly = [entry(1, 9 * 60, 240), entry(1, 14 * 60, 300)];
    expect(weeklyHoursOverlap(weekly)).toBe(false);
  });

  it('rejects overlapping intervals, also across midnight and across the week end', () => {
    expect(weeklyHoursOverlap([entry(1, 9 * 60, 600), entry(1, 18 * 60, 120)])).toBe(true);
    // Monday 22:00 + 4h runs into Tuesday 01:00.
    expect(weeklyHoursOverlap([entry(1, 22 * 60, 240), entry(2, 60, 60)])).toBe(true);
    // Sunday 22:00 + 4h runs into Monday 01:00.
    expect(weeklyHoursOverlap([entry(7, 22 * 60, 240), entry(1, 60, 60)])).toBe(true);
    expect(weeklyHoursOverlap([entry(7, 22 * 60, 240), entry(1, 120, 60)])).toBe(false);
    expect(
      BranchHoursSchema.safeParse({
        weekly: [entry(1, 9 * 60, 600), entry(1, 18 * 60, 120)],
        special: [],
      }).success,
    ).toBe(false);
  });

  it('lets a service type keep its own hours next to the general ones', () => {
    const weekly = [entry(1, 9 * 60, 600), entry(1, 10 * 60, 480, 'delivery')];
    expect(weeklyHoursOverlap(weekly)).toBe(false);
  });

  it('treats a special day without intervals as closed and validates the date', () => {
    const special = (date: string) =>
      BranchHoursSchema.safeParse({
        weekly: [],
        special: [{ date, intervals: [], serviceType: null }],
      }).success;
    expect(special('2027-03-21')).toBe(true);
    expect(special('2027-13-01')).toBe(false);
    expect(special('21.03.2027')).toBe(false);
  });

  it('builds a business type from modules', () => {
    const base = {
      key: 'pharmacy',
      name: { 'uz-Latn': 'Dorixona' },
      requiredDocuments: ['pharma_licence'],
      isActive: true,
    };
    expect(
      SaveBusinessTypeRequestSchema.safeParse({
        ...base,
        modules: ['goods_stock', 'pharmacy', 'delivery'],
      }).success,
    ).toBe(true);
    expect(SaveBusinessTypeRequestSchema.safeParse({ ...base, modules: [] }).success).toBe(false);
    expect(SaveBusinessTypeRequestSchema.safeParse({ ...base, modules: ['taxi'] }).success).toBe(
      false,
    );
  });
});
