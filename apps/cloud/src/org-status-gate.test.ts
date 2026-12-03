import type { UuidV7 } from '@mezon/domain';
import { describe, expect, it } from 'vitest';
import { OrgStatusGate } from './org-status-gate.js';

describe('@mezon/cloud - organization status gate', () => {
  const org = '019b0000-0000-7000-8000-000000000001' as UuidV7;

  it('caches the status briefly and drops it on invalidate', async () => {
    let status = 'active';
    let reads = 0;
    let now = 1_000;
    const gate = new OrgStatusGate(
      {
        getOrganization: (id) => {
          reads += 1;
          return Promise.resolve({ id, name: 'Org', status });
        },
      },
      10_000,
      () => now,
    );
    expect(await gate.isActive(org)).toBe(true);
    status = 'blocked';
    expect(await gate.isActive(org)).toBe(true); // still cached
    expect(reads).toBe(1);
    gate.invalidate(org);
    expect(await gate.isActive(org)).toBe(false);
    status = 'active';
    now += 10_001;
    expect(await gate.isActive(org)).toBe(true); // the cache expired
    expect(reads).toBe(3);
  });

  it('an unknown organization is left to the route (no 403 from the gate)', async () => {
    const gate = new OrgStatusGate({ getOrganization: () => Promise.resolve(null) });
    expect(await gate.isActive(org)).toBe(true);
  });
});
