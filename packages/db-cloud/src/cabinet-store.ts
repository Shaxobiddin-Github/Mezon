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

/** Stock of one product (or variant) at a branch, summed from its stock moves. */
export interface BranchStockRow {
  readonly productId: string;
  readonly variantId: string | null;
  readonly name: string;
  readonly variantName: string | null;
  readonly unit: string;
  readonly trackBatches: boolean;
  readonly qtyMilli: bigint;
  readonly costTiyin: bigint;
}

export interface BranchStockMoveRow {
  readonly id: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly name: string;
  readonly unit: string;
  readonly qtyMilli: bigint;
  readonly costTiyin: bigint;
  readonly reason: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly note: string | null;
  readonly createdAtMs: bigint;
}

/** The fields of a product the cabinet can edit. */
export interface CabinetProductDetail {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly sku: string | null;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  /** True when stock is not counted (a dish, a service): always available. */
  readonly unlimited: boolean;
  readonly hasVariants: boolean;
  readonly barcodes: readonly string[];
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

  /** Whether a kassa (hub device) is paired to the branch; then only that kassa writes its stock. */
  async hasActiveKassa(organizationId: UuidV7, storeId: UuidV7): Promise<boolean> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query(
        `SELECT 1 FROM cloud_devices
          WHERE organization_id = $1 AND store_id = $2 AND status = 'active' AND platform <> 'cloud'
          LIMIT 1`,
        [organizationId, storeId],
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  /** Every stock-kept product (and variant) with its quantity and cost value at the branch. */
  async listBranchStock(organizationId: UuidV7, storeId: UuidV7): Promise<BranchStockRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        product_id: string;
        variant_id: string | null;
        name: string;
        variant_name: string | null;
        unit: string;
        track_batches: boolean;
        qty: string;
        cost: string;
      }>(
        `SELECT p.id AS product_id, v.id AS variant_id, p.name, v.name AS variant_name, p.unit,
                p.track_batches,
                COALESCE(SUM(sm.qty_delta), 0)::text AS qty,
                COALESCE(SUM(sm.cost_value_delta), 0)::text AS cost
           FROM products p
           LEFT JOIN product_variants v
                  ON p.has_variants AND v.organization_id = p.organization_id
                 AND v.product_id = p.id AND v.deleted_at_ms IS NULL
           LEFT JOIN stock_moves sm
                  ON sm.organization_id = p.organization_id AND sm.store_id = $2::uuid
                 AND sm.product_id = p.id
                 AND sm.variant_id IS NOT DISTINCT FROM v.id
          WHERE p.organization_id = $1 AND p.deleted_at_ms IS NULL AND NOT p.unlimited
            AND (NOT p.has_variants OR v.id IS NOT NULL)
          GROUP BY p.id, v.id, p.name, v.name, p.unit, p.track_batches
          ORDER BY p.name, v.name NULLS FIRST
          LIMIT 5000`,
        [organizationId, storeId],
      );
      return res.rows.map((r) => ({
        productId: r.product_id,
        variantId: r.variant_id,
        name: r.name,
        variantName: r.variant_name,
        unit: r.unit,
        trackBatches: r.track_batches,
        qtyMilli: BigInt(r.qty),
        costTiyin: BigInt(r.cost),
      }));
    });
  }

  /** Quantity and cost value of one product (or variant) at the branch. */
  async branchStockOf(
    organizationId: UuidV7,
    storeId: UuidV7,
    productId: UuidV7,
    variantId: UuidV7 | null,
  ): Promise<{ readonly qtyMilli: bigint; readonly costTiyin: bigint }> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ qty: string; cost: string }>(
        `SELECT COALESCE(SUM(qty_delta), 0)::text AS qty,
                COALESCE(SUM(cost_value_delta), 0)::text AS cost
           FROM stock_moves
          WHERE organization_id = $1 AND store_id = $2 AND product_id = $3
            AND variant_id IS NOT DISTINCT FROM $4::uuid`,
        [organizationId, storeId, productId, variantId],
      );
      const r = res.rows[0];
      return { qtyMilli: BigInt(r?.qty ?? '0'), costTiyin: BigInt(r?.cost ?? '0') };
    });
  }

  /** The branch's latest stock moves (newest first), optionally only those of one source. */
  async listBranchStockMoves(
    organizationId: UuidV7,
    storeId: UuidV7,
    opts: { readonly limit?: number; readonly sourceId?: UuidV7 } = {},
  ): Promise<BranchStockMoveRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        product_id: string;
        variant_id: string | null;
        name: string;
        unit: string;
        qty_delta: string;
        cost_value_delta: string;
        reason: string;
        source_type: string;
        source_id: string;
        note: string | null;
        created_at_ms: string;
      }>(
        `SELECT sm.id, sm.product_id, sm.variant_id,
                p.name || COALESCE(' · ' || v.name, '') AS name, p.unit,
                sm.qty_delta::text AS qty_delta, sm.cost_value_delta::text AS cost_value_delta,
                sm.reason, sm.source_type, sm.source_id, sm.note,
                sm.created_at_ms::text AS created_at_ms
           FROM stock_moves sm
           JOIN products p ON p.organization_id = sm.organization_id AND p.id = sm.product_id
           LEFT JOIN product_variants v
                  ON v.organization_id = sm.organization_id AND v.id = sm.variant_id
          WHERE sm.organization_id = $1 AND sm.store_id = $2
            AND ($3::uuid IS NULL OR sm.source_id = $3::uuid)
          ORDER BY sm.hlc DESC, sm.id DESC
          LIMIT $4`,
        [organizationId, storeId, opts.sourceId ?? null, opts.limit ?? 100],
      );
      return res.rows.map((r) => ({
        id: r.id,
        productId: r.product_id,
        variantId: r.variant_id,
        name: r.name,
        unit: r.unit,
        qtyMilli: BigInt(r.qty_delta),
        costTiyin: BigInt(r.cost_value_delta),
        reason: r.reason,
        sourceType: r.source_type,
        sourceId: r.source_id,
        note: r.note,
        createdAtMs: BigInt(r.created_at_ms),
      }));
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

  /** Categories of the organization, by name (the cabinet's product form). */
  async listCategories(
    organizationId: UuidV7,
  ): Promise<{ id: string; name: string; parentId: string | null }[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ id: string; name: string; parent_id: string | null }>(
        `SELECT id::text AS id, name, parent_id::text AS parent_id FROM categories
          WHERE organization_id = $1 AND deleted_at_ms IS NULL
          ORDER BY sort_order, name_search, id`,
        [organizationId],
      );
      return res.rows.map((r) => ({ id: r.id, name: r.name, parentId: r.parent_id }));
    });
  }

  /** Id of the live top-level category with this search key, or null. */
  async findRootCategoryId(organizationId: UuidV7, nameSearch: string): Promise<UuidV7 | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM categories
          WHERE organization_id = $1 AND name_search = $2 AND parent_id IS NULL
            AND deleted_at_ms IS NULL`,
        [organizationId, nameSearch],
      );
      return res.rows[0] ? parseUuidV7(res.rows[0].id) : null;
    });
  }

  /** Is this SKU used by another live product of the organization? */
  async isSkuTaken(organizationId: UuidV7, sku: string, exceptId: UuidV7 | null): Promise<boolean> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query(
        `SELECT 1 FROM products
          WHERE organization_id = $1 AND sku = $2 AND deleted_at_ms IS NULL
            AND ($3::uuid IS NULL OR id <> $3::uuid) LIMIT 1`,
        [organizationId, sku, exceptId],
      );
      return res.rows.length > 0;
    });
  }

  /** Is this barcode already registered in the organization? */
  async isBarcodeTaken(organizationId: UuidV7, barcode: string): Promise<boolean> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query(
        `SELECT 1 FROM product_barcodes
          WHERE organization_id = $1 AND barcode = $2 AND deleted_at_ms IS NULL LIMIT 1`,
        [organizationId, barcode],
      );
      return res.rows.length > 0;
    });
  }

  /** Live barcode rows of a product as sync payloads (to tombstone them with the product). */
  async loadProductBarcodeRows(
    organizationId: UuidV7,
    productId: UuidV7,
  ): Promise<SyncRowPayload[]> {
    const map = columnMap('product_barcodes');
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<Record<string, unknown>>(
        `SELECT * FROM product_barcodes
          WHERE organization_id = $1 AND product_id = $2 AND deleted_at_ms IS NULL
          ORDER BY created_at_ms, id`,
        [organizationId, productId],
      );
      return res.rows.map((r) => toPayload(map, r));
    });
  }

  /** What the cabinet's product form edits, for the given products (a page of the list). */
  async listProductDetails(
    organizationId: UuidV7,
    productIds: readonly UuidV7[],
  ): Promise<CabinetProductDetail[]> {
    if (productIds.length === 0) return [];
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        name: string;
        unit: string;
        sku: string | null;
        category_id: string | null;
        category_name: string | null;
        unlimited: boolean;
        has_variants: boolean;
        barcodes: string[];
      }>(
        `SELECT p.id::text AS id, p.name, p.unit, p.sku, p.category_id::text AS category_id,
                c.name AS category_name, p.unlimited, p.has_variants,
                COALESCE((SELECT array_agg(b.barcode ORDER BY b.created_at_ms, b.id)
                            FROM product_barcodes b
                           WHERE b.organization_id = p.organization_id AND b.product_id = p.id
                             AND b.deleted_at_ms IS NULL), '{}') AS barcodes
           FROM products p
           LEFT JOIN categories c ON c.organization_id = p.organization_id AND c.id = p.category_id
          WHERE p.organization_id = $1 AND p.id = ANY($2::uuid[]) AND p.deleted_at_ms IS NULL`,
        [organizationId, productIds],
      );
      return res.rows.map((r) => ({
        productId: r.id,
        name: r.name,
        unit: r.unit,
        sku: r.sku,
        categoryId: r.category_id,
        categoryName: r.category_name,
        unlimited: r.unlimited,
        hasVariants: r.has_variants,
        barcodes: r.barcodes,
      }));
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

/** A new top-level category, as the kassa would create it. */
export function categoryCreateCommand(p: {
  readonly organizationId: UuidV7;
  readonly categoryId: UuidV7;
  readonly name: string;
  readonly nameSearch: string;
  readonly nowMs: bigint | number;
}): CabinetCommand {
  const now = String(p.nowMs);
  return {
    entity: 'categories',
    entityId: p.categoryId,
    type: 'category.created',
    payload: {
      id: p.categoryId,
      organizationId: p.organizationId,
      name: p.name,
      nameSearch: p.nameSearch,
      parentId: null,
      sortOrder: 0,
      deviceId: p.categoryId, // replaced by the writer
      hlc: '', // replaced by the writer
      createdAtMs: now,
      updatedAtMs: now,
      deletedAtMs: null,
    },
  };
}

/**
 * A product created in the cabinet: the same three events a kassa writes (product, its barcodes,
 * the initial price fact). Fiscal fields stay empty; they are filled where the catalog's tax
 * fields are edited.
 */
export function productCreateCommands(p: {
  readonly organizationId: UuidV7;
  readonly productId: UuidV7;
  readonly categoryId: UuidV7 | null;
  readonly sku: string | null;
  readonly skuSearch: string | null;
  readonly name: string;
  readonly nameSearch: string;
  readonly unit: string;
  readonly unlimited: boolean;
  readonly salePriceTiyin: bigint;
  readonly barcodes: readonly {
    readonly id: UuidV7;
    readonly barcode: string;
    readonly format: string;
  }[];
  readonly changedByUserId: UuidV7;
  readonly priceChangeId: UuidV7;
  readonly nowMs: bigint | number;
}): CabinetCommand[] {
  const now = String(p.nowMs);
  const price = p.salePriceTiyin.toString();
  return [
    {
      entity: 'products',
      entityId: p.productId,
      type: 'product.created',
      payload: {
        id: p.productId,
        organizationId: p.organizationId,
        categoryId: p.categoryId,
        sku: p.sku,
        skuSearch: p.skuSearch,
        name: p.name,
        nameSearch: p.nameSearch,
        unit: p.unit,
        unlimited: p.unlimited,
        minStock: null,
        hasVariants: false,
        trackBatches: false,
        salePrice: price,
        mxik: null,
        packageCode: null,
        vatRateBp: 0,
        deviceId: p.productId, // replaced by the writer
        hlc: '', // replaced by the writer
        createdAtMs: now,
        updatedAtMs: now,
        deletedAtMs: null,
      },
    },
    ...p.barcodes.map((b): CabinetCommand => ({
      entity: 'product_barcodes',
      entityId: b.id,
      type: 'product_barcode.created',
      payload: {
        id: b.id,
        organizationId: p.organizationId,
        productId: p.productId,
        variantId: null,
        barcode: b.barcode,
        format: b.format,
        deviceId: b.id, // replaced by the writer
        hlc: '', // replaced by the writer
        createdAtMs: now,
        updatedAtMs: now,
        deletedAtMs: null,
      },
    })),
    {
      entity: 'price_changes',
      entityId: p.priceChangeId,
      type: 'price_change.recorded',
      payload: {
        id: p.priceChangeId,
        organizationId: p.organizationId,
        productId: p.productId,
        variantId: null,
        oldPrice: null,
        newPrice: price,
        changedByUserId: p.changedByUserId,
        reason: 'initial_price',
        deviceId: p.priceChangeId, // replaced by the writer
        hlc: '', // replaced by the writer
        createdAtMs: now,
      },
    },
  ];
}

/** A product removed in the cabinet: its barcodes and the product itself are tombstoned. */
export function productDeleteCommands(p: {
  readonly product: SyncRowPayload;
  readonly barcodes: readonly SyncRowPayload[];
  readonly nowMs: bigint | number;
}): CabinetCommand[] {
  const now = String(p.nowMs);
  return [
    ...p.barcodes.map((b): CabinetCommand => ({
      entity: 'product_barcodes',
      entityId: parseUuidV7(String(b.id)),
      type: 'product_barcode.deleted',
      payload: { ...b, updatedAtMs: now, deletedAtMs: now },
    })),
    {
      entity: 'products',
      entityId: parseUuidV7(String(p.product.id)),
      type: 'product.deleted',
      payload: { ...p.product, updatedAtMs: now, deletedAtMs: now },
    },
  ];
}
