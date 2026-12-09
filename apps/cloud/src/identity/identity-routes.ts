import {
  API_V1_PREFIX,
  AccountMeResponseSchema,
  AccountSessionsResponseSchema,
  CloseSessionsRequestSchema,
  CloseSessionsResponseSchema,
  RefreshSessionRequestSchema,
  RequestLoginCodeRequestSchema,
  RequestLoginCodeResponseSchema,
  SelectMembershipRequestSchema,
  SelectMembershipResponseSchema,
  SessionTokensSchema,
  UpdateAccountProfileRequestSchema,
  VerifyLoginCodeRequestSchema,
  VerifyLoginCodeResponseSchema,
} from '@mezon/contracts';
import { parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import {
  type AuthenticatedAccount,
  IdentityError,
  type IdentityService,
} from './identity-service.js';
import type { IdentityPolicy } from './policy.js';

export interface IdentityRoutesDeps {
  readonly service: IdentityService;
  readonly policy: IdentityPolicy;
}

const BASE = `${API_V1_PREFIX}/account`;

function sendIdentityError(reply: FastifyReply, err: IdentityError): FastifyReply {
  if (err.retryAfterSec !== undefined) {
    void reply.header('retry-after', String(err.retryAfterSec));
  }
  return reply.code(err.statusCode).send({
    error: err.statusCode === 401 ? 'Unauthorized' : 'Identity Error',
    code: err.code,
    message: err.message,
    ...(err.retryAfterSec !== undefined ? { retryAfterSec: err.retryAfterSec } : {}),
  });
}

/**
 * Unified account endpoints (phase 0): sign in with phone + one-time code, sessions, role
 * chooser. Registered only when a code channel is configured.
 */
export function registerIdentityRoutes(app: FastifyInstance, deps: IdentityRoutesDeps): void {
  const { service, policy } = deps;

  /** Parses the body, runs the handler, turns IdentityError into its HTTP answer. */
  function handle<TSchema extends z.ZodType, TResult>(
    schema: TSchema | null,
    fn: (body: z.output<TSchema>, req: FastifyRequest, reply: FastifyReply) => Promise<TResult>,
  ) {
    return async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      let body = undefined as z.output<TSchema>;
      if (schema) {
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          return reply
            .code(400)
            .send({ error: 'Validation Error', details: parsed.error.flatten() });
        }
        body = parsed.data;
      }
      try {
        return await fn(body, req, reply);
      } catch (err) {
        if (err instanceof IdentityError) {
          return sendIdentityError(reply, err);
        }
        throw err;
      }
    };
  }

  async function requireAccount(req: FastifyRequest): Promise<AuthenticatedAccount> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new IdentityError('UNAUTHORIZED', 401, 'Authentication required');
    }
    return service.authenticate(header.slice(7).trim());
  }

  const userAgent = (req: FastifyRequest) => String(req.headers['user-agent'] ?? '').slice(0, 300);

  // Sending a code costs money, so the per-address limit here is tighter than the global one;
  // the per-phone, per-device and daily limits live in the service.
  const codeLimit = {
    rateLimit: { max: policy.codeRequestsPerMinutePerIp, timeWindow: '1 minute' },
  };
  const verifyLimit = {
    rateLimit: { max: policy.verifyRequestsPerMinutePerIp, timeWindow: '1 minute' },
  };

  app.post(
    `${BASE}/login/code`,
    { config: codeLimit },
    handle(RequestLoginCodeRequestSchema, async (body, req) =>
      RequestLoginCodeResponseSchema.parse(
        await service.requestLoginCode({
          phone: body.phone,
          deviceId: body.deviceId,
          locale: body.locale ?? 'uz-Latn',
          ip: req.ip,
        }),
      ),
    ),
  );

  app.post(
    `${BASE}/login/verify`,
    { config: verifyLimit },
    handle(VerifyLoginCodeRequestSchema, async (body, req) =>
      VerifyLoginCodeResponseSchema.parse(
        await service.verifyLoginCode({
          challengeId: parseUuidV7(body.challengeId),
          code: body.code,
          deviceId: body.deviceId,
          platform: body.platform,
          deviceName: body.deviceName ?? null,
          ip: req.ip,
          userAgent: userAgent(req),
          ...(body.acceptedLegalVersionIds
            ? { acceptedLegalVersionIds: body.acceptedLegalVersionIds }
            : {}),
        }),
      ),
    ),
  );

  app.post(
    `${BASE}/session/refresh`,
    { config: verifyLimit },
    handle(RefreshSessionRequestSchema, async (body, req) =>
      SessionTokensSchema.parse(
        await service.refresh({ refreshToken: body.refreshToken, ip: req.ip }),
      ),
    ),
  );

  app.post(
    `${BASE}/session/logout`,
    handle(null, async (_body, req) => {
      await service.logout(await requireAccount(req));
      return { ok: true };
    }),
  );

  app.get(
    `${BASE}/me`,
    handle(null, async (_body, req) =>
      AccountMeResponseSchema.parse(await service.me(await requireAccount(req))),
    ),
  );

  app.patch(
    `${BASE}/profile`,
    handle(UpdateAccountProfileRequestSchema, async (body, req) =>
      AccountMeResponseSchema.parse(
        await service.updateProfile(await requireAccount(req), {
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
          ...(body.locale !== undefined ? { locale: body.locale } : {}),
        }),
      ),
    ),
  );

  app.post(
    `${BASE}/membership/select`,
    handle(SelectMembershipRequestSchema, async (body, req) =>
      SelectMembershipResponseSchema.parse(
        await service.selectMembership(await requireAccount(req), body.membershipId),
      ),
    ),
  );

  app.get(
    `${BASE}/sessions`,
    handle(null, async (_body, req) =>
      AccountSessionsResponseSchema.parse({
        sessions: await service.listSessions(await requireAccount(req)),
      }),
    ),
  );

  app.post(
    `${BASE}/sessions/close`,
    handle(CloseSessionsRequestSchema, async (body, req) =>
      CloseSessionsResponseSchema.parse({
        closed: await service.closeSessions(await requireAccount(req), body.keepCurrent),
      }),
    ),
  );
}
