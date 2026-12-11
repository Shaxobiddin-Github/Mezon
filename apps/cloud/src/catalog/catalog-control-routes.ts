import { API_V1_PREFIX } from '@mezon/contracts';
import type { CloudCatalogControlStore } from '@mezon/db-cloud';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SettingsService } from '../settings/settings-service.js';
import {
  CATALOG_FLAG_CODES,
  CATALOG_FLAG_SEVERITY,
  type CatalogFlagCode,
  catalogFlags,
  categoryPath,
  loadCatalogControlRules,
} from './catalog-control.js';

const BASE = `${API_V1_PREFIX}/catalog/control`;

const ListQuerySchema = z.strictObject({
  flag: z.enum(CATALOG_FLAG_CODES).optional(),
  severity: z.enum(['block', 'warn']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

interface FlaggedProduct {
  readonly productId: string;
  readonly name: string;
  readonly sku: string | null;
  readonly categoryName: string | null;
  readonly flags: readonly CatalogFlagCode[];
}

/**
 * Catalog control, cabinet side (owner or manager of the organization):
 * - GET /api/v1/catalog/control/summary    how many products carry each flag
 * - GET /api/v1/catalog/control/products   the flagged products (`flag`, `severity`, paging)
 * Flags are computed on read from the synced catalog, so nothing is stored and nothing is
 * hidden from buyers yet. While `catalog.control.enabled` is off both answer `enabled: false`.
 */
export function registerCatalogControlRoutes(
  app: FastifyInstance,
  o: {
    readonly store: CloudCatalogControlStore;
    readonly settings: SettingsService;
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  },
): void {
  const pre = { preHandler: [o.requireAdminAuth] };

  /** `null` while the control is switched off for this organization. */
  const flagged = async (req: FastifyRequest) => {
    const organizationId = req.user!.org;
    const rules = await loadCatalogControlRules(o.settings, { organizationId });
    if (rules === null) return null;
    const [products, categoryRows] = await Promise.all([
      o.store.listProducts(organizationId),
      o.store.listCategories(organizationId),
    ]);
    const categories = new Map(categoryRows.map((c) => [c.categoryId, c]));
    const items: FlaggedProduct[] = [];
    for (const p of products) {
      const path = categoryPath(p.categoryId, categories);
      const flags = catalogFlags({ ...p, categoryPath: path }, rules);
      if (flags.length > 0) {
        items.push({
          productId: p.productId,
          name: p.name,
          sku: p.sku,
          categoryName: path[0] ?? null,
          flags,
        });
      }
    }
    return { totalProducts: products.length, items };
  };

  app.get(`${BASE}/summary`, pre, async (req, reply) => {
    const result = await flagged(req);
    const byFlag = Object.fromEntries(CATALOG_FLAG_CODES.map((code) => [code, 0])) as Record<
      CatalogFlagCode,
      number
    >;
    if (result === null) {
      return reply.send({
        enabled: false,
        totalProducts: 0,
        flaggedProducts: 0,
        blockedProducts: 0,
        byFlag,
      });
    }
    let blockedProducts = 0;
    for (const item of result.items) {
      for (const flag of item.flags) byFlag[flag] += 1;
      if (item.flags.some((f) => CATALOG_FLAG_SEVERITY[f] === 'block')) blockedProducts += 1;
    }
    return reply.send({
      enabled: true,
      totalProducts: result.totalProducts,
      flaggedProducts: result.items.length,
      blockedProducts,
      byFlag,
    });
  });

  app.get(`${BASE}/products`, pre, async (req, reply) => {
    const parsed = ListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        code: 'VALIDATION_ERROR',
        message: 'Validation Error',
        details: parsed.error.flatten(),
      });
    }
    const { flag, severity, limit, offset } = parsed.data;
    const result = await flagged(req);
    if (result === null) return reply.send({ enabled: false, total: 0, items: [] });
    const matching = result.items.filter(
      (item) =>
        (flag === undefined || item.flags.includes(flag)) &&
        (severity === undefined || item.flags.some((f) => CATALOG_FLAG_SEVERITY[f] === severity)),
    );
    return reply.send({
      enabled: true,
      total: matching.length,
      items: matching.slice(offset, offset + limit).map((item) => ({
        ...item,
        flags: item.flags.map((code) => ({ code, severity: CATALOG_FLAG_SEVERITY[code] })),
      })),
    });
  });
}
