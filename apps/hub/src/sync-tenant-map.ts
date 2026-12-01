import type { UuidV7 } from '@mezon/domain';

/**
 * C30: a hub is set up on its own first (`POST /setup` makes a fresh organization and store id),
 * and the owner's cabinet organization in the cloud has its own ids. Pairing links the two but
 * the ids differ, so every pushed event was rejected with TENANT_MISMATCH and the cabinet stayed
 * empty, and every pulled event was written under the cloud ids, invisible to the kassa.
 *
 * The local rows cannot be re-keyed (sales, fiscal documents and the audit log are guarded
 * immutable), so the ids are translated at the sync boundary instead: local → cloud on push,
 * cloud → local on pull. Ids are random UUIDs, so swapping the exact strings is unambiguous; other
 * stores' ids in a pulled event pass through unchanged.
 */
export interface Tenant {
  readonly organizationId: UuidV7;
  readonly storeId: UuidV7;
}

export interface TenantMap {
  readonly local: Tenant;
  readonly cloud: Tenant;
}

function swap(text: string, from: Tenant, to: Tenant): string {
  let out = text;
  if (from.organizationId !== to.organizationId) {
    out = out.split(from.organizationId).join(to.organizationId);
  }
  if (from.storeId !== to.storeId) {
    out = out.split(from.storeId).join(to.storeId);
  }
  return out;
}

function swapId<T extends string | null>(id: T, from: Tenant, to: Tenant): T {
  const raw: string | null = id;
  if (raw === from.organizationId) return to.organizationId as string as T;
  if (raw === from.storeId) return to.storeId as string as T;
  return id;
}

/** True when the hub and the cloud already use the same ids (nothing to translate). */
export function isIdentity(map: TenantMap): boolean {
  return (
    map.local.organizationId === map.cloud.organizationId && map.local.storeId === map.cloud.storeId
  );
}

function translate<E extends { organizationId: string; storeId: string | null; payload: unknown }>(
  event: E,
  from: Tenant,
  to: Tenant,
): E {
  return {
    ...event,
    organizationId: swapId(event.organizationId, from, to),
    storeId: swapId(event.storeId, from, to),
    payload: JSON.parse(swap(JSON.stringify(event.payload), from, to)) as E['payload'],
  };
}

export function eventToCloud<
  E extends { organizationId: string; storeId: string | null; payload: unknown },
>(event: E, map: TenantMap | null): E {
  return map === null || isIdentity(map) ? event : translate(event, map.local, map.cloud);
}

export function eventToLocal<
  E extends { organizationId: string; storeId: string | null; payload: unknown },
>(event: E, map: TenantMap | null): E {
  return map === null || isIdentity(map) ? event : translate(event, map.cloud, map.local);
}
