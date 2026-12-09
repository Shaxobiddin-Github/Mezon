import type { UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

/** What catalog control needs to know about one live product; no photo bytes, no stock. */
export interface CatalogControlProductRow {
  readonly productId: string;
  readonly name: string;
  readonly sku: string | null;
  readonly categoryId: string | null;
  /** The product itself, or at least one of its variants, has a price above zero. */
  readonly hasPrice: boolean;
  readonly hasPhoto: boolean;
  readonly mxik: string | null;
  readonly packageCode: string | null;
  readonly vatRateBp: number;
}

export interface CatalogControlCategoryRow {
  readonly categoryId: string;
  readonly name: string;
  readonly parentId: string | null;
}

/**
 * Read-only view of an organization's catalog for the control rules (forbidden category,
 * missing photo or price, fiscal codes). Everything runs under `withPgTenantContext` (RLS).
 */
export class CloudCatalogControlStore {
  constructor(private readonly pool: pg.Pool) {}

  async listProducts(organizationId: UuidV7): Promise<CatalogControlProductRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        name: string;
        sku: string | null;
        category_id: string | null;
        has_price: boolean;
        has_photo: boolean;
        mxik: string | null;
        package_code: string | null;
        vat_rate_bp: number;
      }>(
        `SELECT p.id, p.name, p.sku, p.category_id, p.mxik, p.package_code, p.vat_rate_bp,
                (p.sale_price > 0 OR EXISTS (
                   SELECT 1 FROM product_variants v
                    WHERE v.organization_id = p.organization_id AND v.product_id = p.id
                      AND v.deleted_at_ms IS NULL AND v.sale_price > 0)) AS has_price,
                EXISTS (
                   SELECT 1 FROM product_images i
                    WHERE i.organization_id = p.organization_id AND i.product_id = p.id
                      AND i.deleted_at_ms IS NULL) AS has_photo
           FROM products p
          WHERE p.organization_id = $1 AND p.deleted_at_ms IS NULL
          ORDER BY p.name_search, p.id`,
        [organizationId],
      );
      return res.rows.map((r) => ({
        productId: r.id,
        name: r.name,
        sku: r.sku,
        categoryId: r.category_id,
        hasPrice: r.has_price,
        hasPhoto: r.has_photo,
        mxik: r.mxik,
        packageCode: r.package_code,
        vatRateBp: Number(r.vat_rate_bp),
      }));
    });
  }

  async listCategories(organizationId: UuidV7): Promise<CatalogControlCategoryRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ id: string; name: string; parent_id: string | null }>(
        `SELECT id, name, parent_id FROM categories
          WHERE organization_id = $1 AND deleted_at_ms IS NULL`,
        [organizationId],
      );
      return res.rows.map((r) => ({ categoryId: r.id, name: r.name, parentId: r.parent_id }));
    });
  }
}
