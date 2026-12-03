import type { BranchHoursDto, ServiceType } from '@mezon/contracts';

const MINUTES_PER_DAY = 1440;
const DAY_MS = 86_400_000;

interface LocalMoment {
  /** ISO date in the branch's timezone, `YYYY-MM-DD`. */
  readonly date: string;
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  readonly weekday: number;
  readonly minuteOfDay: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Wall-clock date, weekday and minute of `atMs` in an IANA timezone. */
export function localMoment(atMs: number, timezone: string): LocalMoment {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  }).formatToParts(new Date(atMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    weekday: WEEKDAYS[get('weekday')] ?? 1,
    minuteOfDay: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function previousDay(moment: LocalMoment): { date: string; weekday: number } {
  const [y, m, d] = moment.date.split('-').map(Number);
  const prev = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) - DAY_MS);
  return {
    date: prev.toISOString().slice(0, 10),
    weekday: moment.weekday === 1 ? 7 : moment.weekday - 1,
  };
}

/** Entries for one service type win over the entries meant for every service type. */
function pickForService<T extends { serviceType: ServiceType | null }>(
  rows: readonly T[],
  serviceType: ServiceType | null,
): readonly T[] {
  if (serviceType !== null) {
    const own = rows.filter((r) => r.serviceType === serviceType);
    if (own.length > 0) return own;
  }
  return rows.filter((r) => r.serviceType === null);
}

/** Intervals that START on the given local day. A special day replaces the weekly schedule. */
function intervalsStartingOn(
  hours: BranchHoursDto,
  day: { date: string; weekday: number },
  serviceType: ServiceType | null,
): readonly { startMinute: number; durationMinutes: number }[] {
  const special = pickForService(
    hours.special.filter((s) => s.date === day.date),
    serviceType,
  );
  if (special.length > 0) return special.flatMap((s) => s.intervals);
  return pickForService(
    hours.weekly.filter((w) => w.weekday === day.weekday),
    serviceType,
  );
}

/**
 * Is the branch open at `atMs` according to its schedule? Hours are "start + duration", so a
 * shift that began yesterday evening and runs past midnight is found by looking at yesterday's
 * intervals too. The "temporarily closed" switch is not part of the schedule: the caller checks it.
 */
export function isOpenAt(
  hours: BranchHoursDto,
  options: { readonly atMs: number; readonly timezone: string; readonly serviceType?: ServiceType },
): boolean {
  const serviceType = options.serviceType ?? null;
  const now = localMoment(options.atMs, options.timezone);
  const today = intervalsStartingOn(hours, now, serviceType);
  if (
    today.some(
      (i) =>
        now.minuteOfDay >= i.startMinute && now.minuteOfDay < i.startMinute + i.durationMinutes,
    )
  ) {
    return true;
  }
  const sinceYesterday = now.minuteOfDay + MINUTES_PER_DAY;
  return intervalsStartingOn(hours, previousDay(now), serviceType).some(
    (i) => sinceYesterday >= i.startMinute && sinceYesterday < i.startMinute + i.durationMinutes,
  );
}
