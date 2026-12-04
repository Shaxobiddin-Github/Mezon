import {
  WeighShopOrderRequestSchema,
  SetShopOrderCourierRequestSchema,
  SetShopOrderStatusRequestSchema,
} from '@mezon/contracts';
import type { FastifyInstance } from 'fastify';
import type { HubAuthService } from './auth-service.js';
import type { HubShopOrdersService, HubShopOrdersView } from './shop-orders-service.js';

/**
 * Stage 4: the branch's online and phone orders at the kassa (any signed-in cashier). Works from
 * the last fetched list when the internet is down; steps wait in a queue until it is back.
 */
export function registerShopOrdersRoutes(
  app: FastifyInstance,
  authService: HubAuthService,
  service: HubShopOrdersService,
): void {
  app.get('/shop-orders', async (request): Promise<HubShopOrdersView> => {
    const session = await authService.authenticate(request.headers.authorization);
    authService.assertPermission(session, 'cart:write');
    return service.getView();
  });

  app.post('/shop-orders/refresh', async (request): Promise<HubShopOrdersView> => {
    const session = await authService.authenticate(request.headers.authorization);
    authService.assertPermission(session, 'cart:write');
    await service.refresh();
    return service.getView();
  });

  app.post<{ Params: { id: string } }>(
    '/shop-orders/:id/status',
    async (request): Promise<HubShopOrdersView> => {
      const session = await authService.authenticate(request.headers.authorization);
      authService.assertPermission(session, 'cart:write');
      const body = SetShopOrderStatusRequestSchema.parse(request.body);
      return service.enqueue({ orderId: request.params.id, kind: 'status', status: body.status });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/shop-orders/:id/courier',
    async (request): Promise<HubShopOrdersView> => {
      const session = await authService.authenticate(request.headers.authorization);
      authService.assertPermission(session, 'cart:write');
      const body = SetShopOrderCourierRequestSchema.parse(request.body);
      return service.enqueue({
        orderId: request.params.id,
        kind: 'courier',
        courier:
          body.courier === null
            ? null
            : { name: body.courier.name, phone: body.courier.phone ?? null },
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/shop-orders/:id/weights',
    async (request): Promise<HubShopOrdersView> => {
      const session = await authService.authenticate(request.headers.authorization);
      authService.assertPermission(session, 'cart:write');
      const body = WeighShopOrderRequestSchema.parse(request.body);
      return service.enqueue({
        orderId: request.params.id,
        kind: 'weights',
        weights: body.lines,
        allowOver: body.allowOver === true,
      });
    },
  );

  app.post('/shop-orders/dropped/clear', async (request): Promise<{ ok: true }> => {
    const session = await authService.authenticate(request.headers.authorization);
    authService.assertPermission(session, 'cart:write');
    service.clearDropped();
    return { ok: true };
  });
}
