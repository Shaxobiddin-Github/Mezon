import type { BookingDto, BookingStatusDto } from '@mezon/contracts';

/** Tashkent is UTC+5 all year. */
const OFFSET_MS = 5 * 3_600_000;
export const DAY_MS = 86_400_000;

/** Midnight of a Tashkent date (YYYY-MM-DD) as epoch ms. */
export function dayStartMs(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) - OFFSET_MS;
}

/** The Tashkent date of an instant. */
export function dateOf(ms: number): string {
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, n: number): string {
  return dateOf(dayStartMs(date) + n * DAY_MS);
}

/** "14:30" in Tashkent time. */
export function clock(ms: number | string): string {
  const d = new Date(Number(ms) + OFFSET_MS);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayOf(date: string): number {
  return (new Date(dayStartMs(date) + OFFSET_MS).getUTCDay() + 6) % 7;
}

/** "09:30" → 570; null for anything else. 24:00 is allowed as the end of a day. */
export function parseTime(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const min = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[2]) < 60 && min <= 1440 ? min : null;
}

export function timeText(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/**
 * A day's hours as staff type them: "09:00-13:00, 14:00-18:00" (empty = day off). Null when it
 * does not read or the intervals overlap.
 */
export function parseDayHours(v: string): [number, number][] | null {
  const text = v.trim();
  if (text === '') return [];
  const out: [number, number][] = [];
  for (const part of text.split(',')) {
    const [a, b] = part.split('-');
    const from = parseTime(a ?? '');
    const to = parseTime(b ?? '');
    if (from === null || to === null || to <= from || from >= 1440) return null;
    out.push([from, to]);
  }
  out.sort((x, y) => x[0] - y[0]);
  return out.every((iv, i) => i === 0 || iv[0] >= (out[i - 1]?.[1] ?? 0)) ? out : null;
}

export function dayHoursText(day: readonly (readonly [number, number])[]): string {
  return day.map(([a, b]) => `${timeText(a)}-${timeText(b)}`).join(', ');
}

/** "2026-12-31, 2027-01-01" → sorted unique dates; null when one does not read. */
export function parseDates(v: string): string[] | null {
  const parts = v
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter((x) => x !== '');
  if (!parts.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))) return null;
  return [...new Set(parts)].sort();
}

/** What staff may do next with a booking. */
export const NEXT_STATUSES: Readonly<Record<BookingStatusDto, readonly BookingStatusDto[]>> = {
  new: ['confirmed', 'cancelled'],
  confirmed: ['done', 'no_show', 'cancelled'],
  done: [],
  no_show: [],
  cancelled: [],
};

/** A day's bookings by resource, in time order; cancelled ones last. */
export function byResource(bookings: readonly BookingDto[]): Map<string, BookingDto[]> {
  const out = new Map<string, BookingDto[]>();
  const sorted = [...bookings].sort(
    (a, b) =>
      Number(a.status === 'cancelled') - Number(b.status === 'cancelled') ||
      Number(a.startsAtMs) - Number(b.startsAtMs),
  );
  for (const b of sorted) out.set(b.resourceId, [...(out.get(b.resourceId) ?? []), b]);
  return out;
}

/** Saved booking links on this phone (so the customer finds them again). */
export interface SavedBooking {
  readonly id: string;
  readonly path: string;
  readonly startsAtMs: string;
  readonly serviceName: string;
}

export function rememberBooking(
  list: readonly SavedBooking[],
  b: SavedBooking,
  nowMs: number,
): SavedBooking[] {
  return [b, ...list.filter((x) => x.id !== b.id)]
    .filter((x) => Number(x.startsAtMs) > nowMs - DAY_MS)
    .slice(0, 10);
}
