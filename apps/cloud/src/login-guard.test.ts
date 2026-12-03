import { describe, expect, it } from 'vitest';
import {
  LoginAttemptGuard,
  PAIR_LOCK_ATTEMPTS,
  PAIR_LOCK_MS,
  loginAttemptKey,
} from './login-guard.js';

describe('LoginAttemptGuard', () => {
  const stranger = loginAttemptKey('user-1', '203.0.113.50');
  const owner = loginAttemptKey('user-1', '198.51.100.7');

  it('locks one account for one address after the allowed wrong attempts', () => {
    const guard = new LoginAttemptGuard();
    for (let i = 1; i < PAIR_LOCK_ATTEMPTS; i += 1) {
      expect(guard.recordFailure(stranger, 1000 + i)).toBe(false);
      expect(guard.isBlocked(stranger, 1000 + i)).toBe(false);
    }
    expect(guard.recordFailure(stranger, 2000)).toBe(true);
    expect(guard.isBlocked(stranger, 2001)).toBe(true);
    // Another address for the same account, and the same address for another account, are free.
    expect(guard.isBlocked(owner, 2001)).toBe(false);
    expect(guard.isBlocked(loginAttemptKey('user-2', '203.0.113.50'), 2001)).toBe(false);
  });

  it('the lock ends after the lock time, counted from the last wrong attempt', () => {
    const guard = new LoginAttemptGuard();
    for (let i = 0; i < PAIR_LOCK_ATTEMPTS; i += 1) guard.recordFailure(stranger, 1000);
    expect(guard.recordFailure(stranger, 5000)).toBe(true);
    expect(guard.isBlocked(stranger, 5000 + PAIR_LOCK_MS - 1)).toBe(true);
    expect(guard.isBlocked(stranger, 5000 + PAIR_LOCK_MS)).toBe(false);
    expect(guard.recordFailure(stranger, 5000 + PAIR_LOCK_MS)).toBe(false);
  });

  it('old failures are forgotten and a successful login clears the count', () => {
    const guard = new LoginAttemptGuard();
    for (let i = 1; i < PAIR_LOCK_ATTEMPTS; i += 1) guard.recordFailure(owner, 1000);
    // The window passed: counting starts again.
    expect(guard.recordFailure(owner, 1000 + PAIR_LOCK_MS)).toBe(false);
    guard.reset(owner);
    for (let i = 1; i < PAIR_LOCK_ATTEMPTS; i += 1) {
      expect(guard.recordFailure(owner, 2000 + PAIR_LOCK_MS)).toBe(false);
    }
  });
});
