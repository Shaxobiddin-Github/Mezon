import {
  type CustomerLoyaltyResponseDto,
  CustomerLoyaltyResponseSchema,
  CustomerIdParamsSchema,
  type LoyaltySettingsDto,
  LoyaltySettingsSchema,
} from '@mezon/contracts';
import type { SqliteLoyaltyStore } from '@mezon/db-local';
import { DomainError, type HubPermission, moneyToTiyin } from '@mezon/domain';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { HubAuthService } from './auth-service.js';

async function authorize(
  authService: HubAuthService,
  request: FastifyRequest,
  permission: HubPermission,
) {
  const session = await authService.authenticate(request.headers.authorization);
  authService.assertPermission(session, permission);
  return session;
}

/**
 * C25 bonus points. Every till reads the rules and a customer's points; only the owner changes the
 * rules (earn share, largest share of a receipt, on/off).
 */
export function registerLoyaltyRoutes(
  app: FastifyInstance,
  authService: HubAuthService,
  store: SqliteLoyaltyStore,
): void {
  app.get('/settings/loyalty', async (request): Promise<LoyaltySettingsDto> => {
    await authorize(authService, request, 'catalog:read');
    return store.getSettings();
  });

  app.put('/settings/loyalty', async (request): Promise<LoyaltySettingsDto> => {
    const session = await authorize(authService, request, 'catalog:write');
    if (session.user.role !== 'owner') {
      throw new DomainError('AUTH_FORBIDDEN', 'Only the owner changes the bonus rules');
    }
    return store.updateSettings(LoyaltySettingsSchema.parse(request.body));
  });

  app.get('/customers/:id/loyalty', async (request): Promise<CustomerLoyaltyResponseDto> => {
    await authorize(authService, request, 'customers:read');
    const params = CustomerIdParamsSchema.parse(request.params);
    const [points, settings] = await Promise.all([
      store.getCustomerPoints(params.id),
      store.getSettings(),
    ]);
    return CustomerLoyaltyResponseSchema.parse({
      customerId: params.id,
      balance: moneyToTiyin(points.balance).toString(),
      settings,
      recent: points.recent.map((e) => ({
        id: e.id,
        entryType: e.entryType,
        points: moneyToTiyin(e.points).toString(),
        saleId: e.saleId,
        createdAtMs: e.createdAtMs.toString(),
      })),
    });
  });
}
