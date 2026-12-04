import { createHash, randomBytes } from 'node:crypto';
import { type B2bBuyerDto, SaveB2bBuyerRequestSchema } from '@mezon/contracts';
import type { B2bBuyerRow, CloudB2bStore, CloudShopStore } from '@mezon/db-cloud';
import { creditLeft } from '@mezon/db-cloud';
import type { UnixMs } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

export const toB2bBuyerDto = (b: B2bBuyerRow): B2bBuyerDto => ({
  id: b.id,
  customerId: b.customerId,
  customerName: b.customerName,
  customerPhone: b.customerPhone,
  companyName: b.companyName,
  tin: b.tin,
  discountBp: b.discountBp,
  creditAllowed: b.creditAllowed,
  isActive: b.isActive,
  note: b.note,
  creditLimit: b.credit.limitTiyin === null ? null : b.credit.limitTiyin.toString(),
  debt: b.credit.debtTiyin.toString(),
  overdue: b.credit.overdueTiyin.toString(),
  openOrders: b.credit.openOrdersTiyin.toString(),
  creditLeft: creditLeft(b.credit).toString(),
});

/**
 * Stage 9, wholesale buyers in the cabinet (owner / manager):
 * - GET /api/v1/admin/b2b/buyers           buyers with debt, overdue and credit left
 * - GET /api/v1/admin/b2b/customers?q=      kassa customers to make a buyer from
 * - PUT /api/v1/admin/b2b/buyers           add or change one; a new link is shown once
 * Credit limits and debts stay in the kassa (customers and their ledger); only the online
 * access, discount and whether credit orders are allowed live here.
 */
export function registerB2bRoutes(
  app: FastifyInstance,
  o: {
    readonly store: CloudB2bStore;
    readonly shops: CloudShopStore;
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly clock: { nowMs(): UnixMs };
  },
): void {
  const pre = { preHandler: [o.requireAdminAuth] };
  const ownerOnly = (req: FastifyRequest, reply: FastifyReply) => {
    const role = req.user!.role;
    if (role === 'owner' || role === 'manager') return false;
    void reply
      .code(403)
      .send({ error: 'Forbidden', code: 'FORBIDDEN', message: 'Owner or manager only' });
    return true;
  };

  app.get('/api/v1/admin/b2b/buyers', pre, async (req, reply) => {
    if (ownerOnly(req, reply)) return reply;
    const rows = await o.store.list(req.user!.org, o.clock.nowMs());
    return { buyers: rows.map(toB2bBuyerDto) };
  });

  app.get<{ Querystring: { q?: string } }>(
    '/api/v1/admin/b2b/customers',
    pre,
    async (req, reply) => {
      if (ownerOnly(req, reply)) return reply;
      const rows = await o.store.searchCustomers(req.user!.org, (req.query.q ?? '').slice(0, 60));
      return {
        customers: rows.map((c) => ({
          id: c.id,
          fullName: c.fullName,
          phone: c.phone,
          creditLimit: c.creditLimitTiyin === null ? null : c.creditLimitTiyin.toString(),
        })),
      };
    },
  );

  app.put('/api/v1/admin/b2b/buyers', pre, async (req, reply) => {
    if (ownerOnly(req, reply)) return reply;
    const parsed = SaveB2bBuyerRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message ?? 'Validation Error',
      });
    }
    const d = parsed.data;
    const shop = await o.shops.getShop(req.user!.org);
    if (shop === null) {
      return reply.code(409).send({
        error: 'SHOP_REQUIRED',
        code: 'SHOP_REQUIRED',
        message: 'Set up the online shop page first: buyers order on its link',
      });
    }
    const token =
      d.id === undefined || d.newLink === true ? randomBytes(24).toString('base64url') : null;
    const saved = await o.store.save({
      organizationId: req.user!.org,
      id: d.id ?? null,
      customerId: d.customerId,
      companyName: d.companyName,
      tin: d.tin && d.tin.length > 0 ? d.tin : null,
      discountBp: d.discountBp,
      creditAllowed: d.creditAllowed,
      isActive: d.isActive,
      note: d.note && d.note.length > 0 ? d.note : null,
      accessTokenHash: token === null ? null : sha256(token),
      nowMs: o.clock.nowMs(),
    });
    if (saved === null) {
      return reply.code(404).send({ error: 'NOT_FOUND', code: 'CUSTOMER_NOT_FOUND' });
    }
    req.log.info(
      {
        event: 'b2b.buyer_saved',
        buyerId: saved.id,
        newLink: token !== null,
        userId: req.user!.sub,
      },
      'B2B buyer saved',
    );
    return {
      buyer: toB2bBuyerDto(saved),
      link: token === null ? null : `/s/${shop.slug}?b2b=${token}`,
    };
  });
}
