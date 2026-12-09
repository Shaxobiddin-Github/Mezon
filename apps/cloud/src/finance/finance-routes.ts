import type { RevenueRow, RiskFundPayoutRow } from '@mezon/db-cloud';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { PlatformRouteContext } from '../platform/platform-routes.js';
import { FinanceError, type FinanceErrorCode, type FinanceService } from './finance.js';

const Day = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/);

const RevenueQuery = z.object({
  groupBy: z.enum(['day', 'region', 'merchant']).default('day'),
  from: Day,
  to: Day,
  regionId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
});

const PayoutListQuery = z.object({
  status: z.enum(['requested', 'approved', 'rejected']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const PayoutBody = z
  .strictObject({
    amountTiyin: z.number().int().min(1).max(1_000_000_000_000),
    recipientKind: z.enum(['courier', 'merchant', 'customer']),
    recipientId: z.string().uuid().optional(),
    orderId: z.string().uuid().optional(),
    regionId: z.string().uuid().optional(),
    reason: z.string().trim().min(1).max(1000),
  })
  .refine((b) => (b.recipientKind === 'customer') === (b.recipientId === undefined), {
    path: ['recipientId'],
  });

const DecisionBody = z.strictObject({ note: z.string().trim().min(1).max(1000).optional() });
const RejectBody = z.strictObject({ note: z.string().trim().min(1).max(1000) });
const IdParams = z.object({ id: z.string().uuid() });

const HTTP_STATUS: Record<FinanceErrorCode, number> = {
  REPORTS_OFF: 404,
  PAYOUTS_OFF: 404,
  RANGE_INVALID: 400,
  RANGE_TOO_LONG: 400,
  REASON_TOO_SHORT: 400,
  AMOUNT_TOO_LARGE: 400,
  NOT_FOUND: 404,
  ALREADY_DECIDED: 409,
  SAME_PERSON: 403,
  INSUFFICIENT_FUND: 409,
};

const n = (v: bigint): number => Number(v);
const nn = (v: bigint | null): number | null => (v === null ? null : Number(v));

function revenueRowView(r: RevenueRow & { readonly totalFeesTiyin: bigint }) {
  return {
    key: r.key,
    label: r.label,
    orders: r.orders,
    courierFeesTiyin: n(r.courierFeesTiyin),
    merchantFeesTiyin: n(r.merchantFeesTiyin),
    platformIncomeTiyin: n(r.platformIncomeTiyin),
    riskFundTiyin: n(r.riskFundTiyin),
    totalFeesTiyin: n(r.totalFeesTiyin),
  };
}

function payoutView(p: RiskFundPayoutRow) {
  return {
    id: p.id,
    status: p.status,
    amountTiyin: n(p.amountTiyin),
    recipientKind: p.recipientKind,
    recipientId: p.recipientId,
    orderId: p.orderId,
    regionId: p.regionId,
    reason: p.reason,
    requestedBy: p.requestedBy,
    requestedAtMs: n(p.requestedAtMs),
    decidedBy: p.decidedBy,
    decidedAtMs: nn(p.decidedAtMs),
    decisionNote: p.decisionNote,
  };
}

/**
 * Money pages of the platform panel (specification 14.1, 14.2), behind the panel's own session:
 * - GET  /api/v1/platform/finance/revenue                         fees by day, region or merchant
 * - GET  /api/v1/platform/finance/risk-fund                       the fund: balance, in, out
 * - GET  /api/v1/platform/finance/risk-fund/payouts               requests and decisions
 * - POST /api/v1/platform/finance/risk-fund/payouts               ask for a payment (reason)
 * - POST /api/v1/platform/finance/risk-fund/payouts/:id/approve   needs a fresh code
 * - POST /api/v1/platform/finance/risk-fund/payouts/:id/reject
 * Reports never write. Every request and decision goes to the platform audit journal.
 */
export function registerFinanceRoutes(
  app: FastifyInstance,
  ctx: PlatformRouteContext,
  finance: FinanceService,
): void {
  const base = '/api/v1/platform/finance';
  const badRequest = (reply: FastifyReply) =>
    reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
  const fail = (reply: FastifyReply, err: unknown) => {
    if (!(err instanceof FinanceError)) throw err;
    return reply
      .code(HTTP_STATUS[err.code])
      .send({ error: 'Finance Error', code: `FINANCE_${err.code}`, details: err.details });
  };
  const actorRef = (id: string) => `platform_admin:${id}`;

  app.get(`${base}/revenue`, ctx.guarded, async (req, reply) => {
    const q = RevenueQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply);
    try {
      const report = await finance.revenue({
        groupBy: q.data.groupBy,
        fromDay: q.data.from,
        toDay: q.data.to,
        regionId: q.data.regionId,
        organizationId: q.data.organizationId,
      });
      return await reply.send({
        groupBy: report.groupBy,
        from: report.fromDay,
        to: report.toDay,
        rows: report.rows.map(revenueRowView),
        total: {
          courierFeesTiyin: n(report.total.courierFeesTiyin),
          merchantFeesTiyin: n(report.total.merchantFeesTiyin),
          platformIncomeTiyin: n(report.total.platformIncomeTiyin),
          riskFundTiyin: n(report.total.riskFundTiyin),
          totalFeesTiyin: n(report.total.totalFeesTiyin),
        },
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get(`${base}/risk-fund`, ctx.guarded, async (_req, reply) => {
    try {
      const f = await finance.riskFund();
      return await reply.send({
        balanceTiyin: n(f.balanceTiyin),
        contributedTiyin: n(f.contributedTiyin),
        paidOutTiyin: n(f.paidOutTiyin),
        pendingTiyin: n(f.pendingTiyin),
        pendingCount: f.pendingCount,
      });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get(`${base}/risk-fund/payouts`, ctx.guarded, async (req, reply) => {
    const q = PayoutListQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply);
    try {
      const rows = await finance.listPayouts(q.data);
      return await reply.send({ payouts: rows.map(payoutView) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post(`${base}/risk-fund/payouts`, ctx.guarded, async (req, reply) => {
    const body = PayoutBody.safeParse(req.body);
    if (!body.success) return badRequest(reply);
    const actor = ctx.actorOf(req);
    try {
      const payout = await finance.requestPayout(
        {
          amountTiyin: BigInt(body.data.amountTiyin),
          recipientKind: body.data.recipientKind,
          recipientId: body.data.recipientId ?? null,
          orderId: body.data.orderId ?? null,
          regionId: body.data.regionId ?? null,
          reason: body.data.reason,
        },
        actorRef(actor.id),
      );
      await ctx.audit(
        req,
        actor,
        'finance.risk_fund.payout_request',
        'ok',
        { type: 'risk_fund_payout', id: payout.id },
        { amountTiyin: n(payout.amountTiyin), recipientKind: payout.recipientKind },
      );
      return await reply.code(201).send({ payout: payoutView(payout) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  const decide = (approve: boolean) =>
    async function handler(
      req: Parameters<PlatformRouteContext['actorOf']>[0],
      reply: FastifyReply,
    ) {
      const params = IdParams.safeParse(req.params);
      const body = (approve ? DecisionBody : RejectBody).safeParse(req.body ?? {});
      if (!params.success || !body.success) return badRequest(reply);
      const actor = ctx.actorOf(req);
      const action = approve
        ? 'finance.risk_fund.payout_approve'
        : 'finance.risk_fund.payout_reject';
      const target = { type: 'risk_fund_payout', id: params.data.id };
      try {
        const payout = await finance.decidePayout({
          id: params.data.id,
          approve,
          decidedBy: actorRef(actor.id),
          note: body.data.note ?? null,
        });
        await ctx.audit(req, actor, action, 'ok', target, { amountTiyin: n(payout.amountTiyin) });
        return await reply.send({ payout: payoutView(payout) });
      } catch (err) {
        if (err instanceof FinanceError) {
          await ctx.audit(req, actor, action, 'denied', target, { code: err.code });
        }
        return fail(reply, err);
      }
    };

  // Money leaves the fund here: the approver must have typed a code within the last minutes.
  app.post(`${base}/risk-fund/payouts/:id/approve`, ctx.confirmed, decide(true));
  app.post(`${base}/risk-fund/payouts/:id/reject`, ctx.guarded, decide(false));
}
