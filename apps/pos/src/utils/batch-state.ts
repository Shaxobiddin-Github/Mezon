const DAY_MS = 24 * 60 * 60 * 1000;

/** A batch's shelf-life state: past its date, within `soonDays`, or fine (or no date). */
export function batchState(
  expiryDateMs: string | null,
  nowMs: number = Date.now(),
  soonDays = 7,
): 'expired' | 'soon' | 'ok' {
  if (expiryDateMs === null) return 'ok';
  const exp = Number(expiryDateMs);
  if (exp <= nowMs) return 'expired';
  if (exp - nowMs <= soonDays * DAY_MS) return 'soon';
  return 'ok';
}
