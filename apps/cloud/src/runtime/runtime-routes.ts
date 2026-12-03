import {
  API_V1_PREFIX,
  AppVersionCheckRequestSchema,
  AppVersionCheckResponseSchema,
} from '@mezon/contracts';
import type { UnixMs } from '@mezon/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SettingsService } from '../settings/settings-service.js';
import { checkAppVersion, resolveModules } from './modules.js';

const ModulesQuerySchema = z.strictObject({
  regionId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
});

/**
 * What every client asks before it shows anything (no sign-in needed):
 * - POST /api/v1/platform/app-version   is this app version still supported?
 * - GET  /api/v1/platform/modules       which modules are switched on here?
 * Both answers come from settings, so the platform changes them without a release.
 */
export function registerRuntimeRoutes(
  app: FastifyInstance,
  o: { readonly settings: SettingsService; readonly clock: { nowMs(): UnixMs } },
): void {
  const limit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const bad = (details: unknown) => ({
    error: 'VALIDATION_ERROR',
    code: 'VALIDATION_ERROR',
    message: 'Validation Error',
    details,
  });

  app.post(`${API_V1_PREFIX}/platform/app-version`, limit, async (req, reply) => {
    const parsed = AppVersionCheckRequestSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(bad(parsed.error.flatten()));
    const result = await checkAppVersion(o.settings, parsed.data.platform, parsed.data.version);
    return reply.send(
      AppVersionCheckResponseSchema.parse({ ...result, serverTimeMs: Number(o.clock.nowMs()) }),
    );
  });

  app.get(`${API_V1_PREFIX}/platform/modules`, limit, async (req, reply) => {
    const parsed = ModulesQuerySchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send(bad(parsed.error.flatten()));
    const modules = await resolveModules(o.settings, parsed.data);
    return reply.send({ modules, serverTimeMs: Number(o.clock.nowMs()) });
  });
}
