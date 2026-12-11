import type { PlatformStore } from '@mezon/db-cloud';
import { type UnixMs, parseUuidV7 } from '@mezon/domain';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PlatformJwtPayload, PlatformJwtService } from '../platform/platform-jwt.js';
import { normalizeIp } from '../platform/platform-routes.js';
import type { TicketRoutesDeps } from './ticket-routes.js';

declare module 'fastify' {
  interface FastifyRequest {
    ticketOperator?: { readonly id: string; readonly name: string };
  }
}

/**
 * Operators of the ticket desk are platform staff. The check is the platform panel's own: the
 * address allow-list, a platform bearer token, a live session and an active staff account,
 * looked up in the database on every request.
 */
export function createTicketOperatorGuard(o: {
  readonly platformJwt: PlatformJwtService;
  readonly store: PlatformStore;
  readonly allowedIps: readonly string[];
  readonly clock: { nowMs(): UnixMs };
}): NonNullable<TicketRoutesDeps['operator']> {
  const allowed = o.allowedIps.map(normalizeIp);
  return {
    preHandler: async (req: FastifyRequest, reply: FastifyReply) => {
      if (allowed.length > 0 && !allowed.includes(normalizeIp(req.ip))) {
        return reply.code(403).send({ error: 'Forbidden', code: 'PLATFORM_IP_DENIED' });
      }
      const header = req.headers.authorization;
      if (!header?.startsWith('Bearer ')) {
        return reply.code(401).send({ error: 'Unauthorized', message: 'Missing Bearer token' });
      }
      let payload: PlatformJwtPayload;
      try {
        payload = await o.platformJwt.verifyAccessToken(header.slice(7).trim());
      } catch {
        return reply.code(401).send({ error: 'Unauthorized', message: 'Invalid or expired token' });
      }
      const [session, admin] = await Promise.all([
        o.store.getSession(payload.sid),
        o.store.getAdminById(payload.sub),
      ]);
      if (
        !session ||
        session.adminId !== payload.sub ||
        session.revokedAtMs !== null ||
        session.expiresAtMs <= BigInt(o.clock.nowMs()) ||
        !admin ||
        admin.status !== 'active'
      ) {
        return reply.code(401).send({ error: 'Unauthorized', message: 'Session is not active' });
      }
      req.ticketOperator = { id: admin.id, name: admin.displayName };
    },
    of: (req) => {
      if (!req.ticketOperator) throw new Error('Operator guard did not run');
      return req.ticketOperator;
    },
    findStaff: async (id) => {
      let staffId;
      try {
        staffId = parseUuidV7(id);
      } catch {
        return null;
      }
      const admin = await o.store.getAdminById(staffId);
      return admin && admin.status === 'active' ? { id: admin.id, name: admin.displayName } : null;
    },
  };
}
