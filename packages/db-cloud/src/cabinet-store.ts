import { type UuidV7, parseUuidV7 } from '@mezon/domain';
import { getTableColumns } from 'drizzle-orm';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';
import { cloudSchemaRegistry } from './schema/registry-instance.js';

/** A synced row as an ordinary sync payload: camelCase keys, bigint as decimal strings. */
export type SyncRowPayload = Record<string, string | number | boolean | null>;

function columnMap(tableName: string): Map<string, string> {
  const meta = cloudSchemaRegistry.get(tableName);
  if (!meta) throw new Error(`Unknown table "${tableName}"`);
  const map = new Map<string, string>();
  for (const [prop, col] of Object.entries(getTableColumns(meta.table))) {
    map.set((col as { name: string }).name, prop);
  }
  return map;
}

function toPayload(map: Map<string, string>, row: Record<string, unknown>): SyncRowPayload {
  const out: SyncRowPayload = {};
  for (const [name, value] of Object.entries(row)) {
    const prop = map.get(name);
    if (prop === undefined) continue;
    out[prop] =
      typeof value === 'bigint'
        ? value.toString()
        : ((value as string | number | boolean | null | undefined) ?? null);
  }
  return out;
}

/** The camelCase property names of a synced table (to build a new row's payload). */
export function syncPayloadKeys(tableName: string): readonly string[] {
  return [...columnMap(tableName).values()];
}

export interface CabinetActor {
  readonly cloudUserId: UuidV7;
  readonly role: 'owner' | 'manager';
  readonly username: string;
  /** The hub `users` row this cabinet login belongs to, when linked. */
  readonly hubUserId: UuidV7 | null;
}

/**
 * T2.7b reads for cabinet writes. Every read runs under the organization's RLS context, so a row of
 * another organization is simply not found.
 */
export class CloudCabinetStore {
  constructor(private readonly pool: pg.Pool) {}

  /** The current row of an organization-scoped synced table as a sync payload, or null. */
  async loadOrgRow(
    organizationId: UuidV7,
    tableName: 'products' | 'users' | 'customers' | 'categories',
    id: UuidV7,
  ): Promise<SyncRowPayload | null> {
    const map = columnMap(tableName);
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM "${tableName}" WHERE organization_id = $1 AND id = $2 AND deleted_at_ms IS NULL`,
        [organizationId, id],
      );
      return res.rows[0] ? toPayload(map, res.rows[0]) : null;
    });
  }

  /** Every live branch override of a product (its variants included), as sync payloads. */
  async listStoreOverrideRows(
    organizationId: UuidV7,
    productId: UuidV7,
  ): Promise<SyncRowPayload[]> {
    const map = columnMap('store_product_overrides');
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM store_product_overrides
          WHERE organization_id = $1 AND product_id = $2 AND deleted_at_ms IS NULL
          ORDER BY target_store_id, variant_id NULLS FIRST`,
        [organizationId, productId],
      );
      return res.rows.map((r) => toPayload(map, r));
    });
  }

  /** The live sale-rules row of a product as a sync payload, or null (no restriction). */
  async loadSaleRulesRow(
    organizationId: UuidV7,
    productId: UuidV7,
  ): Promise<SyncRowPayload | null> {
    const map = columnMap('product_sale_rules');
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM product_sale_rules
          WHERE organization_id = $1 AND product_id = $2 AND deleted_at_ms IS NULL
          LIMIT 1`,
        [organizationId, productId],
      );
      return res.rows[0] ? toPayload(map, res.rows[0]) : null;
    });
  }

  /** Live variants of a product (id, name, own price) for the cabinet's branch price editor. */
  async listVariantRows(organizationId: UuidV7, productId: UuidV7): Promise<SyncRowPayload[]> {
    const map = columnMap('product_variants');
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM product_variants
          WHERE organization_id = $1 AND product_id = $2 AND deleted_at_ms IS NULL
          ORDER BY name, id`,
        [organizationId, productId],
      );
      return res.rows.map((r) => toPayload(map, r));
    });
  }

  /** Whether the store (branch) belongs to the organization. */
  async storeBelongs(organizationId: UuidV7, storeId: UuidV7): Promise<boolean> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query(
        'SELECT 1 FROM cloud_stores WHERE organization_id = $1 AND id = $2',
        [organizationId, storeId],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  /** C29: the live photo row of a product as a sync payload, or null. */
  async loadProductImageRow(
    organizationId: UuidV7,
    productId: UuidV7,
  ): Promise<SyncRowPayload | null> {
    const map = columnMap('product_images');
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM product_images
          WHERE organization_id = $1 AND product_id = $2 AND deleted_at_ms IS NULL
          ORDER BY updated_at_ms DESC LIMIT 1`,
        [organizationId, productId],
      );
      return res.rows[0] ? toPayload(map, res.rows[0]) : null;
    });
  }

  /** C29: live photos of the given products (the cabinet's product list). */
  async listProductImages(
    organizationId: UuidV7,
    productIds: readonly UuidV7[],
  ): Promise<{ readonly productId: string; readonly mime: string; readonly dataBase64: string }[]> {
    if (productIds.length === 0) return [];
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ product_id: string; mime: string; data_base64: string }>(
        `SELECT DISTINCT ON (product_id) product_id::text AS product_id, mime, data_base64
           FROM product_images
          WHERE organization_id = $1 AND product_id = ANY($2::uuid[]) AND deleted_at_ms IS NULL
          ORDER BY product_id, updated_at_ms DESC`,
        [organizationId, productIds],
      );
      return res.rows.map((r) => ({
        productId: r.product_id,
        mime: r.mime,
        dataBase64: r.data_base64,
      }));
    });
  }

  /**
   * The signed-in cabinet user as they are NOW (role and status from the database, not from the
   * access token, which may be minutes old). Null when blocked or no longer owner/manager.
   */
  async getActor(organizationId: UuidV7, cloudUserId: UuidV7): Promise<CabinetActor | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        role: string;
        username: string;
        status: string;
        hub_user_id: string | null;
      }>(
        `SELECT id, role, username, status, hub_user_id FROM cloud_users
          WHERE organization_id = $1 AND id = $2`,
        [organizationId, cloudUserId],
      );
      const r = res.rows[0];
      if (!r || r.status !== 'active' || (r.role !== 'owner' && r.role !== 'manager')) return null;
      let hubUserId: UuidV7 | null = null;
      try {
        hubUserId = r.hub_user_id === null ? null : parseUuidV7(r.hub_user_id);
      } catch {
        hubUserId = null;
      }
      return { cloudUserId: parseUuidV7(r.id), role: r.role, username: r.username, hubUserId };
    });
  }

  /** Kassa devices of the organization (the cloud's own virtual device is not a kassa). */
  async listDevices(organizationId: UuidV7): Promise<
    {
      id: string;
      name: string;
      storeName: string | null;
      platform: string;
      appVersion: string;
      status: string;
      lastSeenAtMs: string;
    }[]
  > {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        name: string;
        store_name: string | null;
        platform: string;
        app_version: string;
        status: string;
        last_seen_at_ms: string;
      }>(
        `SELECT d.id, d.name, s.name AS store_name, d.platform, d.app_version, d.status,
                d.last_seen_at_ms::text AS last_seen_at_ms
           FROM cloud_devices d
           LEFT JOIN cloud_stores s ON s.organization_id = d.organization_id AND s.id::text = d.store_id
          WHERE d.organization_id = $1 AND d.status <> 'system'
          ORDER BY d.status = 'active' DESC, d.last_seen_at_ms DESC, d.id`,
        [organizationId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        storeName: r.store_name,
        platform: r.platform,
        appVersion: r.app_version,
        status: r.status,
        lastSeenAtMs: r.last_seen_at_ms,
      }));
    });
  }

  /** Is this device row the cloud's virtual device (never revocable from the cabinet)? */
  async isSystemDevice(organizationId: UuidV7, id: UuidV7): Promise<boolean> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ status: string }>(
        'SELECT status FROM cloud_devices WHERE organization_id = $1 AND id = $2',
        [organizationId, id],
      );
      return res.rows[0]?.status === 'system';
    });
  }

  /** Staff as the kassas know them (synced `users`), without cabinet attribution rows. */
  async listStaff(
    organizationId: UuidV7,
  ): Promise<
    { id: string; username: string; fullName: string; role: string; isActive: boolean }[]
  > {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        username: string;
        full_name: string;
        role: string;
        is_active: boolean;
      }>(
        `SELECT id, username, full_name, role, is_active FROM users
          WHERE organization_id = $1 AND deleted_at_ms IS NULL AND username NOT LIKE 'kabinet-%'
          ORDER BY is_active DESC, role, full_name, id`,
        [organizationId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        username: r.username,
        fullName: r.full_name,
        role: r.role,
        isActive: r.is_active,
      }));
    });
  }

  /** Price history of a product (newest first), with who changed it. */
  async listPriceChanges(
    organizationId: UuidV7,
    productId: UuidV7,
    limit = 50,
  ): Promise<
    {
      id: string;
      oldPrice: string | null;
      newPrice: string;
      changedByName: string | null;
      reason: string | null;
      createdAtMs: string;
    }[]
  > {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        old_price: string | null;
        new_price: string;
        full_name: string | null;
        reason: string | null;
        created_at_ms: string;
      }>(
        `SELECT pc.id, pc.old_price::text AS old_price, pc.new_price::text AS new_price,
                u.full_name, pc.reason, pc.created_at_ms::text AS created_at_ms
           FROM price_changes pc
           LEFT JOIN users u ON u.organization_id = pc.organization_id AND u.id = pc.changed_by_user_id
          WHERE pc.organization_id = $1 AND pc.product_id = $2
          ORDER BY pc.created_at_ms DESC, pc.id DESC
          LIMIT $3`,
        [organizationId, productId, limit],
      );
      return res.rows.map((r) => ({
        id: r.id,
        oldPrice: r.old_price,
        newPrice: r.new_price,
        changedByName: r.full_name,
        reason: r.reason,
        createdAtMs: r.created_at_ms,
      }));
    });
  }
}

/** A cabinet command (same shape as `CloudCommand` of the event writer). */
export interface CabinetCommand {
  readonly entity: string;
  readonly entityId: UuidV7;
  readonly type: string;
  readonly payload: SyncRowPayload;
}

/**
 * T2.7b attribution row for a cabinet login that is not linked to a hub user: inactive, and with no
 * PIN (credentials are hub-local), so it only names who changed what and can never sign in.
 */
export function cabinetAttributionUserCommand(p: {
  readonly organizationId: UuidV7;
  readonly cloudUserId: UuidV7;
  readonly username: string;
  readonly role: 'owner' | 'manager';
  readonly nowMs: bigint | number;
}): CabinetCommand {
  const now = String(p.nowMs);
  return {
    entity: 'users',
    entityId: p.cloudUserId,
    type: 'user.created',
    payload: {
      id: p.cloudUserId,
      organizationId: p.organizationId,
      username: `kabinet-${p.cloudUserId.slice(-12)}`,
      fullName: `Kabinet: ${p.username}`.slice(0, 120),
      role: p.role,
      isActive: false,
      deviceId: p.cloudUserId, // replaced by the writer
      hlc: '', // replaced by the writer
      createdAtMs: now,
      updatedAtMs: now,
      deletedAtMs: null,
    },
  };
}

/** T2.7b price change: the product row with the new price, and the price-history fact. */
export function priceChangeCommands(p: {
  readonly organizationId: UuidV7;
  readonly product: SyncRowPayload;
  readonly newPriceTiyin: bigint;
  readonly changedByUserId: UuidV7;
  readonly reason: string | null;
  readonly priceChangeId: UuidV7;
  readonly nowMs: bigint | number;
}): CabinetCommand[] {
  const now = String(p.nowMs);
  const productId = parseUuidV7(String(p.product.id));
  const oldPrice = p.product.salePrice === null ? null : String(p.product.salePrice);
  const newPrice = p.newPriceTiyin.toString();
  return [
    {
      entity: 'products',
      entityId: productId,
      type: 'product.updated',
      payload: { ...p.product, salePrice: newPrice, updatedAtMs: now },
    },
    {
      entity: 'price_changes',
      entityId: p.priceChangeId,
      type: 'price_change.recorded',
      payload: {
        id: p.priceChangeId,
        organizationId: p.organizationId,
        productId,
        variantId: null,
        oldPrice,
        newPrice,
        changedByUserId: p.changedByUserId,
        reason: p.reason,
        deviceId: p.priceChangeId, // replaced by the writer
        hlc: '', // replaced by the writer
        createdAtMs: now,
      },
    },
  ];
}
