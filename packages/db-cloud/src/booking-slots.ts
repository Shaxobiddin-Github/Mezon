/**
 * Stage 7: free time of a bookable resource. Pure functions, all times in epoch ms; a day is a
 * Tashkent calendar day (UTC+5, no daylight saving).
 */

export const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** [fromMin, toMin) minutes after midnight; toMin may be 1440. */
export type DayInterval = readonly [number, number];
/** Seven days, Monday first. */
export type WeeklyHours = readonly (readonly DayInterval[])[];

export interface BusySpan {
  readonly startMs: number;
  readonly busyUntilMs: number;
}

export interface SlotResource {
  readonly id: string;
  readonly capacity: number;
  readonly weeklyHours: WeeklyHours;
  /** Dates (YYYY-MM-DD) the resource does not work. */
  readonly daysOff: readonly string[];
}

/** Midnight of a Tashkent date as epoch ms, or null for a malformed date. */
export function tashkentDayStartMs(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const utc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(utc);
  if (d.getUTCDate() !== Number(m[3]) || d.getUTCMonth() !== Number(m[2]) - 1) return null;
  return utc - TASHKENT_OFFSET_MS;
}

/** The Tashkent date of an instant. */
export function tashkentDate(ms: number): string {
  return new Date(ms + TASHKENT_OFFSET_MS).toISOString().slice(0, 10);
}

/** 0 = Monday … 6 = Sunday. */
export function tashkentWeekday(dayStartMs: number): number {
  return (new Date(dayStartMs + TASHKENT_OFFSET_MS).getUTCDay() + 6) % 7;
}

/** True when [start, busyUntil) fits inside one of the resource's working intervals that day. */
export function withinHours(r: SlotResource, startMs: number, busyUntilMs: number): boolean {
  const date = tashkentDate(startMs);
  if (r.daysOff.includes(date)) return false;
  const day = tashkentDayStartMs(date);
  if (day === null) return false;
  const from = (startMs - day) / 60_000;
  const to = (busyUntilMs - day) / 60_000;
  return (r.weeklyHours[tashkentWeekday(day)] ?? []).some(([a, b]) => from >= a && to <= b);
}

/** How many busy spans overlap [start, busyUntil). */
export function overlapCount(
  busy: readonly BusySpan[],
  startMs: number,
  busyUntilMs: number,
): number {
  return busy.filter((b) => b.startMs < busyUntilMs && startMs < b.busyUntilMs).length;
}

/** Whether a new booking [start, busyUntil) fits on the resource. */
export function slotFree(
  r: SlotResource,
  busy: readonly BusySpan[],
  startMs: number,
  busyUntilMs: number,
): boolean {
  return (
    withinHours(r, startMs, busyUntilMs) && overlapCount(busy, startMs, busyUntilMs) < r.capacity
  );
}

/**
 * Start times on a date when the service fits on the resource: every `stepMin` from the start of
 * each working interval, not earlier than `notBeforeMs`.
 */
export function freeStarts(p: {
  readonly resource: SlotResource;
  readonly busy: readonly BusySpan[];
  readonly date: string;
  readonly durationMin: number;
  readonly bufferMin: number;
  readonly stepMin: number;
  readonly notBeforeMs: number;
}): number[] {
  const day = tashkentDayStartMs(p.date);
  if (day === null || p.resource.daysOff.includes(p.date) || p.stepMin <= 0) return [];
  const out: number[] = [];
  const need = p.durationMin + p.bufferMin;
  for (const [a, b] of p.resource.weeklyHours[tashkentWeekday(day)] ?? []) {
    for (let m = a; m + need <= b; m += p.stepMin) {
      const start = day + m * 60_000;
      if (start < p.notBeforeMs) continue;
      const until = start + need * 60_000;
      if (overlapCount(p.busy, start, until) < p.resource.capacity) out.push(start);
    }
  }
  return out;
}

export { DAY_MS };
