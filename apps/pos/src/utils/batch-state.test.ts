import { describe, expect, it } from 'vitest';
import { batchState } from './batch-state.js';

describe('C40 batch shelf-life state', () => {
  const now = 1_000_000_000_000;
  const day = 24 * 60 * 60 * 1000;
  it('expired, within a week, fine, or no date', () => {
    expect(batchState(String(now - 1), now)).toBe('expired');
    expect(batchState(String(now), now)).toBe('expired');
    expect(batchState(String(now + 7 * day), now)).toBe('soon');
    expect(batchState(String(now + 7 * day + 1), now)).toBe('ok');
    expect(batchState(null, now)).toBe('ok');
  });
});
