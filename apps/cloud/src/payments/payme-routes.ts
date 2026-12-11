import { API_V1_PREFIX } from '@mezon/contracts';
import type { FastifyInstance } from 'fastify';
import { PAYME_ERRORS, type PaymeMerchantApi } from './payme-merchant.js';

/**
 * - POST /api/v1/payments/payme/:organizationId   Payme Merchant API endpoint of one merchant
 * Each merchant has its own Payme cash desk and key, so each gets its own address to enter in
 * the Payme cabinet. The answer is always HTTP 200 with a JSON-RPC body: Payme treats any other
 * status as a system error. Nothing answers here until the merchant switches Payme on and
 * stores its keys.
 */
export function registerPaymeRoutes(
  app: FastifyInstance,
  o: { readonly payme: PaymeMerchantApi },
): void {
  void app.register((scope, _opts, done) => {
    const rpcError = (code: number, en: string) => ({
      error: { code, message: { ru: en, uz: en, en } },
      id: null,
    });
    // Payme sends "text/json"; a body that is not JSON is a protocol error, not an HTTP one.
    const parse = (
      _req: unknown,
      body: string,
      next: (err: Error | null, value?: unknown) => void,
    ) => {
      try {
        next(null, JSON.parse(body));
      } catch {
        next(null, undefined);
      }
    };
    scope.removeContentTypeParser(['application/json']);
    scope.addContentTypeParser(['application/json', 'text/json'], { parseAs: 'string' }, parse);

    const path = `${API_V1_PREFIX}/payments/payme/:organizationId`;
    const limit = { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } };

    scope.post<{ Params: { organizationId: string } }>(path, limit, async (req, reply) => {
      if (req.body === undefined || req.body === null || typeof req.body !== 'object') {
        return reply.code(200).send(rpcError(PAYME_ERRORS.parse, 'Parse error'));
      }
      const answer = await o.payme.handle({
        organizationId: req.params.organizationId,
        authorization: req.headers.authorization,
        ip: req.ip,
        body: req.body,
      });
      return reply.code(200).send(answer);
    });
    scope.route({
      method: ['GET', 'PUT', 'PATCH', 'DELETE'],
      url: path,
      ...limit,
      handler: (_req, reply) =>
        reply.code(200).send(rpcError(PAYME_ERRORS.notPost, 'Only POST is accepted')),
    });
    done();
  });
}
