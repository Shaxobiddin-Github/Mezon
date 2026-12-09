import type { CloudBusinessStore } from '@mezon/db-cloud';
import { type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SettingsError, type SettingsService } from './settings-service.js';

const BASE = '/api/v1/admin/settings';

const SetBody = z.strictObject({
  /** A branch; leave out (or null) to set it for the whole organization. */
  storeId: z.string().nullable().optional(),
  /** Null removes the merchant's own value: the branch falls back to the organization, the
   * organization to the platform default. */
  value: z.unknown(),
});

const STATUS: Record<string, number> = {
  UNKNOWN_KEY: 404,
  INVALID_VALUE: 400,
  SCOPE_NOT_ALLOWED: 400,
};

/**
 * The merchant's own settings (cabinet, owner or manager). Only keys registered with
 * `merchantEditable` are listed or accepted here; everything else stays with the platform.
 * - GET /api/v1/admin/settings?storeId=     every merchant setting, value in force and overrides
 * - PUT /api/v1/admin/settings/:key         set or clear the organization's or a branch's value
 * A change takes effect at once and stays in the settings history with the cabinet user's name.
 */
export function registerMerchantSettingsRoutes(
  app: FastifyInstance,
  o: {
    readonly settings: SettingsService;
    readonly business: CloudBusinessStore;
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  },
): void {
  const pre = { preHandler: [o.requireAdminAuth] };
  const bad = (reply: FastifyReply, code: string, message: string, details?: unknown) =>
    reply.code(STATUS[code] ?? 400).send({ error: code, code, message, details });

  const uuid = (raw: unknown): UuidV7 | null => {
    if (typeof raw !== 'string') return null;
    try {
      return parseUuidV7(raw);
    } catch {
      return null;
    }
  };

  /** The branch, checked to belong to the organization; undefined when none was asked for. */
  const branchOf = async (
    org: UuidV7,
    raw: unknown,
  ): Promise<{ storeId: UuidV7; regionId: string | null } | null | undefined> => {
    if (raw === undefined || raw === null || raw === '') return undefined;
    const storeId = uuid(raw);
    if (storeId === null) return null;
    const branch = await o.business.getBranch(org, storeId);
    return branch === null ? null : { storeId, regionId: branch.regionId };
  };

  app.get<{ Querystring: { storeId?: string } }>(BASE, pre, async (req, reply) => {
    const org = req.user!.org;
    const branch = await branchOf(org, req.query.storeId);
    if (branch === null) return bad(reply, 'STORE_NOT_FOUND', 'Branch not found');
    const settings = await o.settings.describeForMerchant({
      organizationId: org,
      storeId: branch?.storeId ?? null,
      regionId: branch?.regionId ?? null,
    });
    return reply.send({ settings });
  });

  app.put<{ Params: { key: string } }>(`${BASE}/:key`, pre, async (req, reply) => {
    const user = req.user!;
    if (user.role !== 'owner' && user.role !== 'manager') {
      return reply
        .code(403)
        .send({ error: 'Forbidden', code: 'FORBIDDEN', message: 'Owner or manager only' });
    }
    const definition = o.settings.registry.setting(req.params.key);
    if (definition === undefined || definition.merchantEditable !== true) {
      return bad(reply, 'UNKNOWN_KEY', 'This setting cannot be changed from the cabinet');
    }
    const parsed = SetBody.safeParse(req.body);
    if (!parsed.success) {
      return bad(reply, 'INVALID_VALUE', 'Validation Error', parsed.error.flatten());
    }
    const branch = await branchOf(user.org, parsed.data.storeId);
    if (branch === null) return bad(reply, 'STORE_NOT_FOUND', 'Branch not found');
    const scope =
      branch === undefined
        ? { kind: 'organization' as const, id: user.org }
        : { kind: 'store' as const, id: branch.storeId };
    try {
      await o.settings.set({
        key: definition.key,
        scope,
        value: parsed.data.value === undefined ? null : parsed.data.value,
        actor: {
          id: `cabinet_user:${user.sub}`,
          name: user.imp ? `${user.name} (platforma)` : user.name,
        },
      });
    } catch (err) {
      if (err instanceof SettingsError) return bad(reply, err.code, err.message, err.details);
      throw err;
    }
    req.log.info(
      {
        event: 'merchant.setting_changed',
        key: definition.key,
        scope: scope.kind,
        userId: user.sub,
      },
      'Merchant setting changed',
    );
    const settings = await o.settings.describeForMerchant({
      organizationId: user.org,
      storeId: branch?.storeId ?? null,
      regionId: branch?.regionId ?? null,
    });
    return reply.send({ setting: settings.find((s) => s.key === definition.key) ?? null });
  });
}
