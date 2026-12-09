import { API_V1_PREFIX } from '@mezon/contracts';
import type { AntifraudFlagRow } from '@mezon/db-cloud';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AntifraudService } from './antifraud-service.js';
import { FRAUD_RULES } from './rules.js';

const BASE = `${API_V1_PREFIX}/admin/delivery/fraud-flags`;

const ListQuery = z.strictObject({
  orderId: z.string().uuid().optional(),
  phone: z
    .string()
    .regex(/^\+998\d{9}$/)
    .optional(),
  rule: z.enum(FRAUD_RULES).optional(),
  /** `createdAtMs` of the last flag of the previous page. */
  before: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/** Counts and money are decimal strings; times are milliseconds. */
export function toAntifraudFlagDto(f: AntifraudFlagRow) {
  return {
    id: f.id,
    orderId: f.orderId,
    rule: f.rule,
    orderStatus: f.orderStatus,
    customerPhone: f.customerPhone,
    observed: f.observed.toString(),
    threshold: f.threshold.toString(),
    createdAtMs: Number(f.createdAtMs),
  };
}

/**
 * The merchant's view of the anti-fraud journal (cabinet token):
 * - GET /api/v1/admin/delivery/fraud-flags   flags on the merchant's own orders, newest first
 * The organization always comes from the token.
 */
export function registerAntifraudRoutes(
  app: FastifyInstance,
  o: {
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly antifraud: AntifraudService;
  },
): void {
  app.get(BASE, { preHandler: [o.requireAdminAuth] }, async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        code: 'VALIDATION_ERROR',
        message: 'Validation Error',
        details: q.error.flatten(),
      });
    }
    const limit = q.data.limit ?? 50;
    const rows = await o.antifraud.list(req.user!.org, {
      orderId: q.data.orderId,
      customerPhone: q.data.phone,
      rule: q.data.rule,
      beforeCreatedAtMs: q.data.before === undefined ? undefined : BigInt(q.data.before),
      limit,
    });
    const last = rows.at(-1);
    return reply.send({
      flags: rows.map(toAntifraudFlagDto),
      nextBefore: rows.length === limit && last ? last.createdAtMs.toString() : null,
    });
  });
}
