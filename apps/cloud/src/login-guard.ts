/**
 * Failed-login lock for one account FROM ONE CLIENT ADDRESS (audit 2026-12, finding 4).
 *
 * The account-wide lock (5 wrong passwords -> everybody locked out for 5 minutes) let any stranger
 * who knows a login keep its owner out for as long as they liked. The 5-attempt lock now applies
 * to the pair (account, client address): the stranger locks only themselves, the owner on another
 * address still gets in. The account-wide lock stays as a backstop against guessing from many
 * addresses at once, at a much higher count (ACCOUNT_LOCK_ATTEMPTS).
 *
 * Kept in memory: a restart forgets the pair locks (the account-wide counter is in the database),
 * which costs an attacker nothing they could not get by waiting five minutes.
 */
export const PAIR_LOCK_ATTEMPTS = 5;
export const PAIR_LOCK_MS = 5 * 60 * 1000;
/** Wrong passwords since the last successful login, from all addresses together. */
export const ACCOUNT_LOCK_ATTEMPTS = 50;
/** Upper bound of remembered pairs; the oldest are dropped first. */
const MAX_ENTRIES = 50_000;

interface Entry {
  failures: number;
  /** Start of the current counting window, or of the lock once `failures` reached the limit. */
  sinceMs: number;
}

export function loginAttemptKey(userId: string, clientAddress: string): string {
  return `${userId}|${clientAddress}`;
}

export class LoginAttemptGuard {
  private readonly entries = new Map<string, Entry>();

  isBlocked(key: string, nowMs: number): boolean {
    const entry = this.live(key, nowMs);
    return entry !== undefined && entry.failures >= PAIR_LOCK_ATTEMPTS;
  }

  /** Counts one wrong password. Returns true when the pair is locked now. */
  recordFailure(key: string, nowMs: number): boolean {
    const entry = this.live(key, nowMs);
    if (entry === undefined) {
      if (this.entries.size >= MAX_ENTRIES) this.dropOldest();
      this.entries.set(key, { failures: 1, sinceMs: nowMs });
      return PAIR_LOCK_ATTEMPTS <= 1;
    }
    entry.failures += 1;
    if (entry.failures >= PAIR_LOCK_ATTEMPTS) {
      // The lock runs from the last wrong attempt.
      entry.sinceMs = nowMs;
      return true;
    }
    return false;
  }

  reset(key: string): void {
    this.entries.delete(key);
  }

  /** The entry if it has not expired (failures and locks are forgotten after PAIR_LOCK_MS). */
  private live(key: string, nowMs: number): Entry | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (nowMs - entry.sinceMs >= PAIR_LOCK_MS) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private dropOldest(): void {
    // Map keeps insertion order: the first keys are the oldest.
    let toDrop = Math.ceil(MAX_ENTRIES / 10);
    for (const key of this.entries.keys()) {
      this.entries.delete(key);
      toDrop -= 1;
      if (toDrop <= 0) break;
    }
  }
}
