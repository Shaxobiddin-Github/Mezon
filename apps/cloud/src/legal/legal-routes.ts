import {
  API_V1_PREFIX,
  AcceptLegalDocumentsRequestSchema,
  ClientPlatformSchema,
  LegalAudienceSchema,
  LegalConsentStatusResponseSchema,
  LegalDocumentKindSchema,
  LegalDocumentResponseSchema,
  LegalDocumentsResponseSchema,
  type MembershipKind,
  PlatformLocaleSchema,
} from '@mezon/contracts';
import type { UnixMs } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type AuthenticatedAccount, IdentityError } from '../identity/identity-service.js';
import { LegalError, type LegalService } from './legal-service.js';

const BASE = `${API_V1_PREFIX}/legal`;

const DocumentsQuerySchema = z.strictObject({
  audience: LegalAudienceSchema.optional(),
  locale: PlatformLocaleSchema.optional(),
});
const DocumentQuerySchema = z.strictObject({
  locale: PlatformLocaleSchema.optional(),
  version: z.coerce.number().int().positive().optional(),
});
const ConsentsQuerySchema = z.strictObject({
  locale: PlatformLocaleSchema.optional(),
  platform: ClientPlatformSchema.optional(),
});

/** Roles of an account that count for consent: everything that is not blocked. */
export function consentMembershipKinds(
  auth: Pick<AuthenticatedAccount, 'memberships'>,
): MembershipKind[] {
  return [...new Set(auth.memberships.filter((m) => m.status !== 'blocked').map((m) => m.kind))];
}

/**
 * Legal documents and consents:
 * - GET  /api/v1/legal/documents          versions in force (no sign-in: shown on the sign-in screen)
 * - GET  /api/v1/legal/documents/:kind    one document with its text
 * - GET  /api/v1/legal/consents           what the signed-in account must accept and what it has
 * - POST /api/v1/legal/consents           "I accept these versions"
 * While `legal.consent.enabled` is off the lists are empty and nothing is recorded.
 */
export function registerLegalRoutes(
  app: FastifyInstance,
  o: {
    readonly service: LegalService;
    readonly authenticate: (accessToken: string) => Promise<AuthenticatedAccount>;
    readonly clock: { nowMs(): UnixMs };
  },
): void {
  const { service } = o;
  const limit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };

  const fail = (reply: FastifyReply, err: unknown): FastifyReply => {
    if (err instanceof LegalError || err instanceof IdentityError) {
      return reply.code(err.statusCode).send({
        error: err.statusCode === 401 ? 'Unauthorized' : 'Legal Error',
        code: err.code,
        message: err.message,
      });
    }
    throw err;
  };
  const bad = (reply: FastifyReply, details: unknown): FastifyReply =>
    reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR', details });

  const requireAccount = (req: FastifyRequest): Promise<AuthenticatedAccount> => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new IdentityError('UNAUTHORIZED', 401, 'Authentication required');
    }
    return o.authenticate(header.slice(7).trim());
  };

  app.get(`${BASE}/documents`, limit, async (req, reply) => {
    const query = DocumentsQuerySchema.safeParse(req.query);
    if (!query.success) return bad(reply, query.error.flatten());
    const result = await service.currentDocuments({
      ...(query.data.audience ? { audience: query.data.audience } : {}),
      locale: query.data.locale ?? 'uz-Latn',
    });
    return reply.send(
      LegalDocumentsResponseSchema.parse({ ...result, serverTimeMs: Number(o.clock.nowMs()) }),
    );
  });

  app.get<{ Params: { kind: string } }>(`${BASE}/documents/:kind`, limit, async (req, reply) => {
    const kind = LegalDocumentKindSchema.safeParse(req.params.kind);
    const query = DocumentQuerySchema.safeParse(req.query);
    if (!kind.success) return bad(reply, kind.error.flatten());
    if (!query.success) return bad(reply, query.error.flatten());
    try {
      return await reply.send(
        LegalDocumentResponseSchema.parse(
          await service.getDocument({
            kind: kind.data,
            locale: query.data.locale ?? 'uz-Latn',
            ...(query.data.version !== undefined ? { version: query.data.version } : {}),
          }),
        ),
      );
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get(`${BASE}/consents`, limit, async (req, reply) => {
    const query = ConsentsQuerySchema.safeParse(req.query);
    if (!query.success) return bad(reply, query.error.flatten());
    try {
      const auth = await requireAccount(req);
      return await reply.send(
        LegalConsentStatusResponseSchema.parse(
          await service.status({
            account: auth.account,
            membershipKinds: consentMembershipKinds(auth),
            ...(query.data.locale ? { locale: query.data.locale } : {}),
          }),
        ),
      );
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post(`${BASE}/consents`, limit, async (req, reply) => {
    const query = ConsentsQuerySchema.safeParse(req.query);
    const body = AcceptLegalDocumentsRequestSchema.safeParse(req.body);
    if (!query.success) return bad(reply, query.error.flatten());
    if (!body.success) return bad(reply, body.error.flatten());
    try {
      const auth = await requireAccount(req);
      const locale = query.data.locale ?? auth.account.locale;
      await service.accept({
        account: auth.account,
        versionIds: body.data.versionIds,
        strict: true,
        evidence: {
          context: 'prompt',
          locale,
          platform: auth.session.platform,
          sessionId: auth.session.id,
          ip: req.ip,
          userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
        },
      });
      return await reply.send(
        LegalConsentStatusResponseSchema.parse(
          await service.status({
            account: auth.account,
            membershipKinds: consentMembershipKinds(auth),
            locale,
          }),
        ),
      );
    } catch (err) {
      return fail(reply, err);
    }
  });
}
