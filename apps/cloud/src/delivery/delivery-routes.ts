import { API_V1_PREFIX, GeoPointSchema } from '@mezon/contracts';
import type { UnixMs } from '@mezon/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { resolveModules } from '../runtime/modules.js';
import type { SettingsService } from '../settings/settings-service.js';
import {
  estimateRoadMeters,
  loadDeliveryPricingRules,
  quoteDelivery,
  straightLineMeters,
} from './pricing.js';

const QuoteRequestSchema = z.strictObject({
  /** Pick-up point (the branch). */
  from: GeoPointSchema,
  /** The customer's point on the map. */
  to: GeoPointSchema,
  regionId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  weightG: z.number().int().min(0).max(10_000_000).optional(),
  errand: z.boolean().optional(),
  /** Order kind and courier transport pick the tariff. */
  kind: z.string().min(1).max(40).optional(),
  vehicleKind: z.string().min(1).max(40).optional(),
  floor: z.number().int().min(0).max(200).optional(),
  urgent: z.boolean().optional(),
});

/**
 * - POST /api/v1/delivery/quote   the delivery price between two points
 * One answer for the site, the app and the kassa: nobody computes the price on its own. The
 * route exists only where the delivery module is switched on for that region or merchant.
 */
export function registerDeliveryRoutes(
  app: FastifyInstance,
  o: { readonly settings: SettingsService; readonly clock: { nowMs(): UnixMs } },
): void {
  const limit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

  app.post(`${API_V1_PREFIX}/delivery/quote`, limit, async (req, reply) => {
    const parsed = QuoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: 'VALIDATION_ERROR',
        code: 'VALIDATION_ERROR',
        message: 'Validation Error',
        details: parsed.error.flatten(),
      });
    }
    const body = parsed.data;
    const context = { regionId: body.regionId, organizationId: body.organizationId };
    const modules = await resolveModules(o.settings, context);
    if (!modules.delivery) {
      return reply.code(404).send({
        error: 'NOT_FOUND',
        code: 'DELIVERY_NOT_AVAILABLE',
        message: 'Delivery is not available here',
      });
    }
    const rules = await loadDeliveryPricingRules(o.settings, context);
    const straightM = straightLineMeters(body.from, body.to);
    const quote = quoteDelivery(
      {
        distanceM: estimateRoadMeters(straightM, rules.roadFactorPermille),
        weightG: body.weightG,
        errand: body.errand,
        kind: body.kind ?? 'goods',
        vehicleKind: body.vehicleKind,
        floor: body.floor,
        urgent: body.urgent,
        nowMs: Number(o.clock.nowMs()),
      },
      rules,
    );
    return reply.send({
      quote,
      /** How the distance was obtained; `estimate` until a routing engine is connected. */
      distanceSource: 'estimate',
      serverTimeMs: Number(o.clock.nowMs()),
    });
  });
}
