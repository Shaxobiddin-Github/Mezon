import {
  SaveTradePermitRequestSchema,
  type TradePermitDto,
  type TradePermitsResponseDto,
} from '@mezon/contracts';
import type {
  CloudBusinessStore,
  CloudPermitStore,
  CloudShopStore,
  TradePermitRow,
} from '@mezon/db-cloud';
import { permitInForce } from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { LICENCE_SETTINGS } from './licence-settings.js';
import type { SettingsService } from './settings/settings-service.js';

const DAY_MS = 86_400_000n;

/** A permit's state at `nowMs` (for the cabinet list). */
export function permitState(
  p: TradePermitRow,
  nowMs: bigint,
  warnDays: number,
): TradePermitDto['state'] {
  if (p.isRevoked) return 'revoked';
  if (p.validFromMs > nowMs) return 'not_started';
  if (p.validUntilMs !== null && p.validUntilMs <= nowMs) return 'expired';
  if (p.validUntilMs !== null && p.validUntilMs - nowMs <= BigInt(warnDays) * DAY_MS) {
    return 'expiring';
  }
  return 'in_force';
}

/**
 * Stage 8, the merchant's trade permits register (owner / manager):
 * - GET /api/v1/admin/permits   permits with their state, and the platform's rules in force
 * - PUT /api/v1/admin/permits   add or change one (no delete: revoke keeps the history)
 */
export function registerPermitRoutes(
  app: FastifyInstance,
  o: {
    readonly store: CloudPermitStore;
    readonly shops: CloudShopStore;
    readonly business: CloudBusinessStore;
    readonly settings: SettingsService;
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly clock: { nowMs(): UnixMs };
  },
): void {
  const pre = { preHandler: [o.requireAdminAuth] };
  const bad = (reply: FastifyReply, message = 'Validation Error') =>
    reply.code(400).send({ error: 'VALIDATION_ERROR', code: 'VALIDATION_ERROR', message });

  /** The rules in force for the organization's shop branch (region from the branch). */
  const rules = async (org: UuidV7) => {
    const shop = await o.shops.getShop(org);
    let regionId: string | null = null;
    if (shop !== null) {
      try {
        regionId = (await o.business.getBranch(org, parseUuidV7(shop.storeId)))?.regionId ?? null;
      } catch {
        regionId = null;
      }
    }
    const ctx = { organizationId: org, storeId: shop?.storeId ?? null, regionId };
    const [onlineKinds, deliveryKinds, permitRequired, warnDays] = await Promise.all([
      o.settings.get(LICENCE_SETTINGS.onlineKinds, ctx),
      o.settings.get(LICENCE_SETTINGS.deliveryKinds, ctx),
      o.settings.get(LICENCE_SETTINGS.permitRequired, ctx),
      o.settings.get(LICENCE_SETTINGS.warnDays, ctx),
    ]);
    return { shop, onlineKinds, deliveryKinds, permitRequired, warnDays };
  };

  app.get('/api/v1/admin/permits', pre, async (req) => {
    const org = req.user!.org;
    const now = BigInt(o.clock.nowMs());
    const [r, permits, productKinds] = await Promise.all([
      rules(org),
      o.store.list(org),
      o.store.productKinds(org),
    ]);
    const storeId = r.shop?.storeId ?? '';
    const inForce = new Set(
      permits.filter((p) => permitInForce(p, storeId, now)).map((p) => p.kind),
    );
    const body: TradePermitsResponseDto = {
      permits: permits.map((p) => ({
        id: p.id,
        kind: p.kind,
        number: p.number,
        issuedBy: p.issuedBy,
        storeId: p.storeId,
        validFromMs: p.validFromMs.toString(),
        validUntilMs: p.validUntilMs === null ? null : p.validUntilMs.toString(),
        note: p.note,
        isRevoked: p.isRevoked,
        state: permitState(p, now, r.warnDays),
      })),
      onlineKinds: r.onlineKinds,
      deliveryKinds: r.deliveryKinds,
      permitRequired: r.permitRequired,
      warnDays: r.warnDays,
      productKinds: productKinds.map((k) => ({
        ...k,
        sellableOnline:
          r.onlineKinds.includes(k.kind) && (!r.permitRequired || inForce.has(k.kind)),
      })),
    };
    return body;
  });

  app.put('/api/v1/admin/permits', pre, async (req, reply) => {
    const user = req.user!;
    if (user.role !== 'owner' && user.role !== 'manager') {
      return reply
        .code(403)
        .send({ error: 'Forbidden', code: 'FORBIDDEN', message: 'Owner or manager only' });
    }
    const parsed = SaveTradePermitRequestSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, parsed.error.issues[0]?.message);
    const d = parsed.data;
    const until = d.validUntilMs === null ? null : BigInt(d.validUntilMs);
    if (until !== null && until <= BigInt(d.validFromMs)) return bad(reply, 'End before start');
    const saved = await o.store.save({
      organizationId: user.org,
      id: d.id ?? null,
      kind: d.kind,
      number: d.number,
      issuedBy: d.issuedBy && d.issuedBy.length > 0 ? d.issuedBy : null,
      storeId: d.storeId ?? null,
      validFromMs: BigInt(d.validFromMs),
      validUntilMs: until,
      note: d.note && d.note.length > 0 ? d.note : null,
      isRevoked: d.isRevoked,
      nowMs: o.clock.nowMs(),
    });
    if (saved === null)
      return reply.code(404).send({ error: 'NOT_FOUND', code: 'PERMIT_NOT_FOUND' });
    req.log.info(
      { event: 'permit.saved', permitId: saved.id, kind: saved.kind, userId: user.sub },
      'Trade permit saved',
    );
    return { ok: true };
  });
}
