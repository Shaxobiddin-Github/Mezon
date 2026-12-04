import { API_V1_PREFIX } from '@mezon/contracts';
import type { FastifyInstance } from 'fastify';
import type { ClickShopApi } from './click-shop.js';

/**
 * - POST /api/v1/payments/click/:organizationId/prepare    Click SHOP API, Prepare
 * - POST /api/v1/payments/click/:organizationId/complete   Click SHOP API, Complete
 * Each merchant has its own Click service and secret key, so each gets its own two addresses to
 * give to Click. Click posts a form and expects JSON. Nothing passes the signature check until
 * the merchant switches Click on and stores its keys.
 */
export function registerClickRoutes(
  app: FastifyInstance,
  o: { readonly click: ClickShopApi },
): void {
  void app.register((scope, _opts, done) => {
    scope.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string', bodyLimit: 16_384 },
      (_req, body, next) => {
        next(null, Object.fromEntries(new URLSearchParams(body as string)));
      },
    );
    const limit = { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } };
    for (const [name, action] of [
      ['prepare', 0],
      ['complete', 1],
    ] as const) {
      scope.post<{ Params: { organizationId: string } }>(
        `${API_V1_PREFIX}/payments/click/:organizationId/${name}`,
        limit,
        async (req, reply) => {
          const form =
            typeof req.body === 'object' && req.body !== null
              ? (req.body as Record<string, unknown>)
              : {};
          const answer = await o.click.handle({
            organizationId: req.params.organizationId,
            action,
            form,
          });
          return reply.code(200).send(answer);
        },
      );
    }
    done();
  });
}
