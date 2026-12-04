import {
  API_V1_PREFIX,
  AccountDeletionRequestSchema,
  AccountDeletionStatusResponseSchema,
  RequestAccountDeletionRequestSchema,
} from '@mezon/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AccountDeletionError, type AccountDeletionService } from './account-deletion-service.js';
import {
  type AuthenticatedAccount,
  IdentityError,
  type IdentityService,
} from './identity-service.js';

export interface AccountDeletionRoutesDeps {
  /** Only `authenticate` is used: who is asking. */
  readonly identity: Pick<IdentityService, 'authenticate'>;
  readonly service: AccountDeletionService;
}

const BASE = `${API_V1_PREFIX}/account`;

/**
 * Specification 12.15: "Delete my account" and "Give me my data", for the signed-in person only.
 *   GET    /account/deletion   what is in the way, and the open request if there is one
 *   POST   /account/deletion   ask for deletion (the person types their number again)
 *   DELETE /account/deletion   change one's mind before the date
 *   GET    /account/export     one's own data as a JSON file
 */
export function registerAccountDeletionRoutes(
  app: FastifyInstance,
  deps: AccountDeletionRoutesDeps,
): void {
  const { identity, service } = deps;

  async function requireAccount(req: FastifyRequest): Promise<AuthenticatedAccount> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new IdentityError('UNAUTHORIZED', 401, 'Authentication required');
    }
    return identity.authenticate(header.slice(7).trim());
  }

  function handle(fn: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
    return async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      try {
        return await fn(req, reply);
      } catch (err) {
        if (err instanceof IdentityError) {
          return reply.code(err.statusCode).send({
            error: err.statusCode === 401 ? 'Unauthorized' : 'Identity Error',
            code: err.code,
            message: err.message,
          });
        }
        if (err instanceof AccountDeletionError) {
          return reply.code(err.statusCode).send({
            error: 'Account Deletion Error',
            code: err.code,
            message: err.message,
            ...(err.blockers.length > 0 ? { blockers: err.blockers } : {}),
          });
        }
        throw err;
      }
    };
  }

  // Both are rare, deliberate actions; a tight limit costs an honest person nothing.
  const rareLimit = { rateLimit: { max: 10, timeWindow: '1 hour' } };

  app.get(
    `${BASE}/deletion`,
    handle(async (req) =>
      AccountDeletionStatusResponseSchema.parse(await service.status(await requireAccount(req))),
    ),
  );

  app.post(
    `${BASE}/deletion`,
    { config: rareLimit },
    handle(async (req, reply) => {
      const parsed = RequestAccountDeletionRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Validation Error', details: parsed.error.flatten() });
      }
      return AccountDeletionRequestSchema.parse(
        await service.request(await requireAccount(req), parsed.data),
      );
    }),
  );

  app.delete(
    `${BASE}/deletion`,
    handle(async (req) => {
      await service.cancel(await requireAccount(req));
      return { ok: true };
    }),
  );

  app.get(
    `${BASE}/export`,
    { config: rareLimit },
    handle(async (req, reply) => {
      const file = await service.exportData(await requireAccount(req));
      void reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', 'attachment; filename="guzar-account-data.json"')
        .header('cache-control', 'no-store');
      return file;
    }),
  );
}
