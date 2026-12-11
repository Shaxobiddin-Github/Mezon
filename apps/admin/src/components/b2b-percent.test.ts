import { describe, expect, it } from 'vitest';
import { percentToBp } from './B2bBuyersPanel.js';

describe('stage 9: B2B discount input', () => {
  it('turns a typed percent into basis points and refuses what the server would', () => {
    expect(percentToBp('')).toBe(0);
    expect(percentToBp('10')).toBe(1000);
    expect(percentToBp('12,5')).toBe(1250);
    expect(percentToBp('0.25')).toBe(25);
    expect(percentToBp('90')).toBe(9000);
    expect(percentToBp('95')).toBeNull();
    expect(percentToBp('-1')).toBeNull();
    expect(percentToBp('abc')).toBeNull();
  });
});
