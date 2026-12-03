import type { CloudTenantStore } from '@mezon/db-cloud';
import type { UuidV7 } from '@mezon/domain';

/**
 * Tells whether an organization may use the API. A platform superadmin can block an organization;
 * its cabinet tokens and its devices are then refused. The status is cached for a few seconds so
 * the check costs one query per organization, not one per request; a block made in this process
 * drops the cached value at once (`invalidate`).
 */
export class OrgStatusGate {
  private readonly cache = new Map<string, { readonly active: boolean; readonly atMs: number }>();

  constructor(
    private readonly tenantStore: Pick<CloudTenantStore, 'getOrganization'>,
    private readonly ttlMs: number = 10_000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async isActive(organizationId: UuidV7): Promise<boolean> {
    const hit = this.cache.get(organizationId);
    const nowMs = this.now();
    if (hit && nowMs - hit.atMs < this.ttlMs) return hit.active;
    const org = await this.tenantStore.getOrganization(organizationId);
    // An unknown organization is not this gate's business: the route's own lookups refuse it.
    const active = org === null || org.status === 'active';
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(organizationId, { active, atMs: nowMs });
    return active;
  }

  invalidate(organizationId: UuidV7): void {
    this.cache.delete(organizationId);
  }
}
