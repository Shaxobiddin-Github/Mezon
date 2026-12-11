import type { CloudCabinetStore, CloudDeviceStore } from '@mezon/db-cloud';
import { SaleRulesValuesSchema } from '@mezon/contracts';
import { DomainError, type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  type CabinetProductInput,
  CabinetWriteError,
  type CloudCabinetService,
} from './cabinet-service.js';

const PriceBody = z.strictObject({
  /** New sale price in tiyin, decimal string. */
  newPrice: z.string().regex(/^(0|[1-9]\d{0,14})$/),
  reason: z.string().trim().max(200).optional(),
});

const ImageBody = z.strictObject({
  mime: z.enum(['image/jpeg', 'image/webp', 'image/png']),
  dataBase64: z.string().min(16).max(220_000),
});

const Money = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const ProductFields = {
  name: z.string().max(400),
  unit: z.string().max(16),
  /** Sale price in tiyin, decimal string. */
  price: Money,
  sku: z.string().max(200).nullable(),
  categoryId: z.string().nullable(),
  categoryName: z.string().max(400),
  unlimited: z.boolean(),
};
const ProductCreateBody = z.strictObject({
  ...ProductFields,
  sku: ProductFields.sku.optional(),
  categoryId: ProductFields.categoryId.optional(),
  categoryName: ProductFields.categoryName.optional(),
  unlimited: ProductFields.unlimited.optional(),
  barcodes: z.array(z.string().max(200)).max(10).optional(),
});
const ProductUpdateBody = z.strictObject(ProductFields).partial();

/** At most this many products per photo request (a page of the cabinet's list is 30). */
const MAX_IMAGE_IDS = 40;

const STATUS: Record<CabinetWriteError['code'], number> = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  REJECTED: 409,
  CONFLICT: 409,
};

/**
 * T2.7b cabinet writes (owner / manager). Bearer access token like every admin route; the role and
 * status are re-read from the database for each write.
 */
export function registerCabinetRoutes(
  app: FastifyInstance,
  o: {
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly service: CloudCabinetService;
    readonly store: CloudCabinetStore;
    readonly deviceStore: CloudDeviceStore;
    readonly clock: { nowMs(): UnixMs };
    /** Merchant setting: a cabinet write-off may take a branch's stock below zero. */
    readonly allowNegativeStock?: (org: UuidV7, storeId: UuidV7) => Promise<boolean>;
  },
): void {
  const idParam = (raw: string): UuidV7 | null => {
    try {
      return parseUuidV7(raw);
    } catch {
      return null;
    }
  };

  const sendWriteError = (reply: FastifyReply, err: unknown) => {
    if (err instanceof CabinetWriteError) {
      return reply
        .code(STATUS[err.code])
        .send({ error: err.code, code: err.code, message: err.message });
    }
    throw err;
  };

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id/price',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      const body = PriceBody.safeParse(req.body);
      if (productId === null || !body.success) {
        return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
      }
      try {
        const res = await o.service.changeProductPrice({
          organizationId: user.org,
          cloudUserId: user.sub,
          productId,
          newPriceTiyin: BigInt(body.data.newPrice),
          reason: body.data.reason && body.data.reason.length > 0 ? body.data.reason : null,
        });
        req.log.info(
          { event: 'cabinet.price_changed', productId, userId: user.sub, changed: res.changed },
          'Cabinet price change',
        );
        return await reply.code(200).send({
          productId,
          oldPrice: res.oldPrice,
          newPrice: body.data.newPrice,
          changed: res.changed,
        });
      } catch (err) {
        if (err instanceof CabinetWriteError) {
          return reply
            .code(STATUS[err.code])
            .send({ error: err.code, code: err.code, message: err.message });
        }
        throw err;
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id/price-changes',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      if (productId === null) return reply.code(400).send({ error: 'Validation Error' });
      return reply.code(200).send({ changes: await o.store.listPriceChanges(user.org, productId) });
    },
  );

  // Branch prices and availability of a product (owner / manager change them).
  const BranchPriceBody = z.strictObject({
    variantId: z.string().nullable().optional(),
    /** Tiyin as a decimal string; null = the organization price applies at the branch. */
    salePrice: z
      .string()
      .regex(/^(0|[1-9]\d{0,14})$/)
      .nullable(),
    isAvailable: z.boolean(),
  });

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id/branch-prices',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const productId = idParam(req.params.id);
      if (productId === null) return reply.code(400).send({ error: 'Validation Error' });
      try {
        return await reply
          .code(200)
          .send(await o.service.listBranchPrices({ organizationId: req.user!.org, productId }));
      } catch (err) {
        return sendWriteError(reply, err);
      }
    },
  );

  app.put<{ Params: { id: string; storeId: string } }>(
    '/api/v1/admin/products/:id/branch-prices/:storeId',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      const storeId = idParam(req.params.storeId);
      const body = BranchPriceBody.safeParse(req.body);
      const variantId = body.success && body.data.variantId ? idParam(body.data.variantId) : null;
      if (
        productId === null ||
        storeId === null ||
        !body.success ||
        (body.data.variantId && variantId === null)
      ) {
        return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
      }
      try {
        const override = await o.service.setBranchPrice({
          organizationId: user.org,
          cloudUserId: user.sub,
          productId,
          storeId,
          variantId,
          salePriceTiyin: body.data.salePrice === null ? null : BigInt(body.data.salePrice),
          isAvailable: body.data.isAvailable,
        });
        req.log.info(
          { event: 'cabinet.branch_price_set', productId, storeId, userId: user.sub },
          'Cabinet branch price',
        );
        return await reply.code(200).send({ override });
      } catch (err) {
        return sendWriteError(reply, err);
      }
    },
  );

  // Stock of a branch without a kassa: receive goods and write them off in the cabinet.
  app.get<{ Querystring: { storeId?: string } }>(
    '/api/v1/admin/stock',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const storeId = idParam(req.query.storeId ?? '');
      if (storeId === null) return reply.code(400).send({ error: 'Validation Error' });
      try {
        return await reply
          .code(200)
          .send(await o.service.getBranchStock({ organizationId: req.user!.org, storeId }));
      } catch (err) {
        return sendWriteError(reply, err);
      }
    },
  );

  const StockBody = z.strictObject({
    storeId: z.string(),
    kind: z.enum(['receive', 'writeoff']),
    reason: z.string().min(1).max(40),
    note: z.string().trim().max(300).nullable().optional(),
    lines: z
      .array(
        z.strictObject({
          productId: z.string(),
          variantId: z.string().nullable().optional(),
          /** Milli-units (1000 = 1 unit). */
          qty: z.string().regex(/^[1-9]\d{0,12}$/),
          /** Receive: cost of one unit in tiyin. */
          unitCost: z
            .string()
            .regex(/^(0|[1-9]\d{0,14})$/)
            .optional(),
        }),
      )
      .min(1)
      .max(200),
  });

  app.post(
    '/api/v1/admin/stock/moves',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const body = StockBody.safeParse(req.body);
      const storeId = body.success ? idParam(body.data.storeId) : null;
      if (!body.success || storeId === null) {
        return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
      }
      const lines = [];
      for (const l of body.data.lines) {
        const productId = idParam(l.productId);
        const variantId = l.variantId ? idParam(l.variantId) : null;
        if (productId === null || (l.variantId && variantId === null)) {
          return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
        }
        lines.push({
          productId,
          variantId,
          qtyMilli: BigInt(l.qty),
          ...(l.unitCost !== undefined ? { unitCostTiyin: BigInt(l.unitCost) } : {}),
        });
      }
      try {
        const allowNegative =
          o.allowNegativeStock === undefined
            ? false
            : await o.allowNegativeStock(user.org, storeId);
        const res = await o.service.recordBranchStock({
          organizationId: user.org,
          cloudUserId: user.sub,
          storeId,
          kind: body.data.kind,
          reason: body.data.reason,
          note: body.data.note ?? null,
          lines,
          allowNegative,
        });
        req.log.info(
          { event: 'cabinet.stock_recorded', storeId, kind: body.data.kind, userId: user.sub },
          'Cabinet stock entry',
        );
        return await reply.code(201).send(res);
      } catch (err) {
        return sendWriteError(reply, err);
      }
    },
  );

  // Product sale rules (18+, prescription, online / delivery, quantity step, marking, licence).
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id/sale-rules',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const productId = idParam(req.params.id);
      if (productId === null) return reply.code(400).send({ error: 'Validation Error' });
      try {
        return await reply.code(200).send({
          rules: await o.service.getSaleRules({ organizationId: req.user!.org, productId }),
        });
      } catch (err) {
        return sendWriteError(reply, err);
      }
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id/sale-rules',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      const body = SaleRulesValuesSchema.safeParse(req.body);
      if (productId === null || !body.success) {
        return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
      }
      const d = body.data;
      try {
        const rules = await o.service.setSaleRules({
          organizationId: user.org,
          cloudUserId: user.sub,
          productId,
          values: {
            ...d,
            qtyStep: d.qtyStep === null ? null : BigInt(d.qtyStep),
            minQty: d.minQty === null ? null : BigInt(d.minQty),
          },
        });
        req.log.info(
          { event: 'cabinet.sale_rules_set', productId, userId: user.sub },
          'Cabinet sale rules',
        );
        return await reply.code(200).send({ rules });
      } catch (err) {
        return sendWriteError(reply, err);
      }
    },
  );

  // Catalog editing in the cabinet, for a business without a kassa (or one that prefers it).
  const toInput = (
    b: z.infer<typeof ProductUpdateBody> & { barcodes?: string[] },
  ): CabinetProductInput | null => {
    let categoryId: UuidV7 | null | undefined;
    if (b.categoryId === undefined || b.categoryId === null) categoryId = b.categoryId;
    else {
      categoryId = idParam(b.categoryId);
      if (categoryId === null) return null;
    }
    return {
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.unit !== undefined ? { unit: b.unit } : {}),
      ...(b.price !== undefined ? { priceTiyin: BigInt(b.price) } : {}),
      ...(b.sku !== undefined ? { sku: b.sku } : {}),
      ...(categoryId !== undefined ? { categoryId } : {}),
      ...(b.categoryName !== undefined ? { categoryName: b.categoryName } : {}),
      ...(b.unlimited !== undefined ? { unlimited: b.unlimited } : {}),
      ...(b.barcodes !== undefined ? { barcodes: b.barcodes } : {}),
    };
  };

  app.get('/api/v1/admin/categories', { preHandler: [o.requireAdminAuth] }, async (req, reply) => {
    return reply.code(200).send({ categories: await o.store.listCategories(req.user!.org) });
  });

  app.post('/api/v1/admin/products', { preHandler: [o.requireAdminAuth] }, async (req, reply) => {
    const user = req.user!;
    const body = ProductCreateBody.safeParse(req.body);
    const input = body.success ? toInput(body.data) : null;
    if (input === null) {
      return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
    }
    try {
      const res = await o.service.createProduct({
        organizationId: user.org,
        cloudUserId: user.sub,
        input,
      });
      req.log.info(
        { event: 'cabinet.product_created', productId: res.productId, userId: user.sub },
        'Product created',
      );
      return await reply.code(201).send(res);
    } catch (err) {
      return sendWriteError(reply, err);
    }
  });

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      const body = ProductUpdateBody.safeParse(req.body);
      const input = body.success ? toInput(body.data) : null;
      if (productId === null || input === null) {
        return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
      }
      try {
        const res = await o.service.updateProduct({
          organizationId: user.org,
          cloudUserId: user.sub,
          productId,
          input,
        });
        req.log.info(
          { event: 'cabinet.product_updated', productId, userId: user.sub, changed: res.changed },
          'Product updated',
        );
        return await reply.code(200).send({ productId, ...res });
      } catch (err) {
        return sendWriteError(reply, err);
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      if (productId === null) return reply.code(400).send({ error: 'Validation Error' });
      try {
        await o.service.deleteProduct({
          organizationId: user.org,
          cloudUserId: user.sub,
          productId,
        });
      } catch (err) {
        return sendWriteError(reply, err);
      }
      req.log.info({ event: 'cabinet.product_deleted', productId, userId: user.sub }, 'Deleted');
      return reply.code(200).send({ productId, deleted: true });
    },
  );

  /** Editable fields (category, barcodes, stock counting) of a page of the product list. */
  app.get<{ Querystring: { ids?: string } }>(
    '/api/v1/admin/products/details',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const raw = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
      const ids: UuidV7[] = [];
      for (const part of raw) {
        const id = idParam(part.trim());
        if (id === null) return reply.code(400).send({ error: 'Validation Error' });
        ids.push(id);
      }
      if (ids.length > MAX_IMAGE_IDS) return reply.code(400).send({ error: 'Validation Error' });
      return reply.code(200).send({ items: await o.store.listProductDetails(req.user!.org, ids) });
    },
  );

  // C29: product photos in the cabinet (owner / manager change them; any admin user sees them).
  app.get<{ Querystring: { ids?: string } }>(
    '/api/v1/admin/products/images',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const raw = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
      const ids: UuidV7[] = [];
      for (const part of raw) {
        const id = idParam(part.trim());
        if (id === null) return reply.code(400).send({ error: 'Validation Error' });
        ids.push(id);
      }
      if (ids.length > MAX_IMAGE_IDS) return reply.code(400).send({ error: 'Validation Error' });
      return reply.code(200).send({ images: await o.store.listProductImages(req.user!.org, ids) });
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id/image',
    { preHandler: [o.requireAdminAuth], bodyLimit: 300_000 },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      const body = ImageBody.safeParse(req.body);
      if (productId === null || !body.success) {
        return reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
      }
      try {
        await o.service.setProductImage({
          organizationId: user.org,
          cloudUserId: user.sub,
          productId,
          mime: body.data.mime,
          dataBase64: body.data.dataBase64,
        });
      } catch (err) {
        return sendWriteError(reply, err);
      }
      req.log.info(
        { event: 'cabinet.product_image_set', productId, userId: user.sub },
        'Photo set',
      );
      return reply.code(200).send({ productId, saved: true });
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/products/:id/image',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const productId = idParam(req.params.id);
      if (productId === null) return reply.code(400).send({ error: 'Validation Error' });
      try {
        await o.service.deleteProductImage({
          organizationId: user.org,
          cloudUserId: user.sub,
          productId,
        });
      } catch (err) {
        return sendWriteError(reply, err);
      }
      req.log.info(
        { event: 'cabinet.product_image_deleted', productId, userId: user.sub },
        'Photo removed',
      );
      return reply.code(200).send({ productId, deleted: true });
    },
  );

  app.get('/api/v1/admin/devices', { preHandler: [o.requireAdminAuth] }, async (req, reply) => {
    return reply.code(200).send({ devices: await o.store.listDevices(req.user!.org) });
  });

  // Revoking a kassa is the owner's decision (same rule as the main API); a manager may only view.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/devices/:id/revoke',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      const user = req.user!;
      const id = idParam(req.params.id);
      if (id === null) return reply.code(400).send({ error: 'Validation Error' });
      const actor = await o.store.getActor(user.org, user.sub);
      if (actor === null || actor.role !== 'owner') {
        return reply.code(403).send({ error: 'FORBIDDEN', code: 'FORBIDDEN' });
      }
      if (await o.store.isSystemDevice(user.org, id)) {
        return reply.code(404).send({ error: 'Not Found' });
      }
      try {
        await o.deviceStore.revokeDevice({
          organizationId: user.org,
          deviceDbId: id,
          nowMs: o.clock.nowMs(),
        });
      } catch (err) {
        if (err instanceof DomainError && err.code === 'DEVICE_NOT_FOUND') {
          return reply.code(404).send({ error: 'Not Found' });
        }
        throw err;
      }
      req.log.info({ event: 'cabinet.device_revoked', deviceId: id, userId: user.sub }, 'Revoked');
      return reply.code(200).send({ status: 'revoked' });
    },
  );

  app.get('/api/v1/admin/staff', { preHandler: [o.requireAdminAuth] }, async (req, reply) => {
    return reply.code(200).send({ staff: await o.store.listStaff(req.user!.org) });
  });
}
