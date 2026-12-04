import {
  API_V1_PREFIX,
  type BranchDto,
  type BranchHoursDto,
  BranchHoursSchema,
  BranchListResponseSchema,
  BranchResponseSchema,
  type BusinessModule,
  BusinessModuleSchema,
  type BusinessTypeDto,
  BusinessTypeListResponseSchema,
  LocalizedTextSchema,
  type MerchantProfileDto,
  SaveBranchRequestSchema,
  SaveMerchantProfileRequestSchema,
} from '@mezon/contracts';
import type {
  BranchRow,
  BusinessTypeRow,
  CloudBusinessStore,
  MerchantProfileRow,
} from '@mezon/db-cloud';
import { DomainError, type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SettingsService } from '../settings/settings-service.js';
import { MODULE_CATALOG } from './module-catalog.js';

const BASE = `${API_V1_PREFIX}/business`;

export type BusinessEvent =
  | {
      readonly name: 'merchant.profile_saved';
      readonly organizationId: string;
      readonly businessTypeKey: string;
      readonly isNew: boolean;
    }
  | {
      readonly name: 'branch.profile_saved' | 'branch.hours_saved';
      readonly organizationId: string;
    };

const EMPTY_HOURS: BranchHoursDto = { weekly: [], special: [] };

function parseJson<T>(raw: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (raw === null) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export function toBusinessTypeDto(row: BusinessTypeRow): BusinessTypeDto {
  return {
    key: row.key,
    name: parseJson(row.nameJson, LocalizedTextSchema, { 'uz-Latn': row.key }),
    modules: parseJson(row.modulesJson, z.array(BusinessModuleSchema), []),
    requiredDocuments: parseJson(row.requiredDocumentsJson, z.array(z.string()), []),
    settingsPreset: parseJson(row.settingsPresetJson, z.record(z.string(), z.unknown()), {}),
    sortOrder: row.sortOrder,
    isActive: row.isActive,
  };
}

function toMerchantProfileDto(row: MerchantProfileRow): MerchantProfileDto {
  return {
    organizationId: row.organizationId,
    businessTypeKey: row.businessTypeKey,
    status: row.status,
    modules: parseJson(row.modulesJson, z.array(BusinessModuleSchema), []),
    updatedAtMs: Number(row.updatedAtMs),
  };
}

/** A store without a saved profile is a branch that is not shown in the marketplace yet. */
export function toBranchDto(row: BranchRow): BranchDto {
  const updated =
    row.profileUpdatedAtMs !== null && row.profileUpdatedAtMs > row.storeUpdatedAtMs
      ? row.profileUpdatedAtMs
      : row.storeUpdatedAtMs;
  return {
    id: row.storeId,
    organizationId: row.organizationId,
    regionId: row.regionId,
    name: row.displayName ?? row.storeName,
    address: row.address,
    landmark: row.landmark,
    location: row.lat !== null && row.lon !== null ? { lat: row.lat, lon: row.lon } : null,
    phone: row.phone,
    description: parseJson(row.descriptionJson, LocalizedTextSchema.nullable(), null),
    isActive: row.storeIsActive && row.isListed === true,
    temporarilyClosed: row.temporarilyClosed ?? false,
    hours: parseJson(row.hoursJson, BranchHoursSchema, EMPTY_HOURS),
    createdAtMs: Number(row.storeCreatedAtMs),
    updatedAtMs: Number(updated),
  };
}

/**
 * Phase 0 business core, cabinet side (owner / manager of the organization):
 * - GET  /api/v1/business/types                      active business types (templates)
 * - GET  /api/v1/business/profile                    the organization's type and modules
 * - PUT  /api/v1/business/profile                    owner only
 * - GET  /api/v1/business/branches                   every store with its marketplace profile
 * - PUT  /api/v1/business/branches/:storeId          address, landmark, map point, phone, text
 * - PUT  /api/v1/business/branches/:storeId/hours    the whole working-hours schedule
 * A branch is an existing store; these routes never change the store the kassa works with.
 */
export function registerBusinessRoutes(
  app: FastifyInstance,
  o: {
    readonly store: CloudBusinessStore;
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly clock: { nowMs(): UnixMs };
    /** Told about things worth counting; must not throw. */
    readonly onEvent?: (event: BusinessEvent) => void;
    /** Stage 10: writes the chosen type's settings preset for the merchant. */
    readonly settings?: SettingsService;
  },
): void {
  const pre = { preHandler: [o.requireAdminAuth] };
  const bad = (reply: FastifyReply, message: string, details?: unknown) =>
    reply.code(400).send({ error: 'VALIDATION_ERROR', code: 'VALIDATION_ERROR', message, details });
  const notFound = (reply: FastifyReply) =>
    reply
      .code(404)
      .send({ error: 'NOT_FOUND', code: 'STORE_NOT_FOUND', message: 'Store not found' });
  const ownerOnly = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (req.user?.role === 'owner') return true;
    void reply
      .code(403)
      .send({ error: 'Forbidden', code: 'FORBIDDEN', message: 'Only the owner may change this' });
    return false;
  };
  const storeIdOf = (raw: string): UuidV7 | null => {
    try {
      return parseUuidV7(raw);
    } catch {
      return null;
    }
  };

  const applyPreset = async (
    type: BusinessTypeDto,
    organizationId: string,
    userId: string,
  ): Promise<string[]> => {
    const settings = o.settings;
    const entries = Object.entries(type.settingsPreset);
    if (settings === undefined || entries.length === 0) return [];
    const views = await settings.describeForMerchant({ organizationId });
    const applied: string[] = [];
    for (const [key, value] of entries) {
      const view = views.find((v) => v.key === key);
      if (view === undefined || view.organizationValue !== null) continue;
      try {
        await settings.set({
          key,
          scope: { kind: 'organization', id: organizationId },
          value,
          actor: { id: userId, name: `business type: ${type.key}` },
          note: `Preset of business type ${type.key}`,
        });
        applied.push(key);
      } catch {
        // A preset the platform saved earlier may no longer fit the setting: skip it.
      }
    }
    return applied;
  };

  app.get(`${BASE}/types`, pre, async (_req, reply) => {
    const rows = await o.store.listBusinessTypes(true);
    return reply.send(
      BusinessTypeListResponseSchema.parse({
        businessTypes: rows.map(toBusinessTypeDto),
        moduleCatalog: MODULE_CATALOG,
      }),
    );
  });

  app.get(`${BASE}/profile`, pre, async (req, reply) => {
    const row = await o.store.getMerchantProfile(req.user!.org);
    return reply.send({ profile: row ? toMerchantProfileDto(row) : null });
  });

  app.put(`${BASE}/profile`, pre, async (req, reply) => {
    if (!ownerOnly(req, reply)) return reply;
    const parsed = SaveMerchantProfileRequestSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, 'Validation Error', parsed.error.flatten());
    const type = (await o.store.listBusinessTypes(true))
      .map(toBusinessTypeDto)
      .find((t) => t.key === parsed.data.businessTypeKey);
    if (!type) return bad(reply, 'Unknown business type', { field: 'businessTypeKey' });
    const modules = [...new Set<BusinessModule>(parsed.data.modules)];
    const foreign = modules.filter((m) => !type.modules.includes(m));
    if (foreign.length > 0) {
      return bad(reply, 'Module is not part of this business type', {
        field: 'modules',
        modules: foreign,
      });
    }
    const before = await o.store.getMerchantProfile(req.user!.org);
    const existed = before !== null;
    const saved = await o.store.saveMerchantProfile({
      organizationId: req.user!.org,
      businessTypeKey: type.key,
      modulesJson: JSON.stringify(modules),
      // The platform approves a merchant; the cabinet can only apply.
      statusIfNew: 'application',
      nowMs: o.clock.nowMs(),
    });
    o.onEvent?.({
      name: 'merchant.profile_saved',
      organizationId: req.user!.org,
      businessTypeKey: type.key,
      isNew: !existed,
    });
    // A new or changed type fills the merchant's settings it has not set itself.
    const appliedSettings =
      before?.businessTypeKey === type.key
        ? []
        : await applyPreset(type, req.user!.org, req.user!.sub);
    return reply.send({ profile: toMerchantProfileDto(saved), appliedSettings });
  });

  app.get(`${BASE}/branches`, pre, async (req, reply) => {
    const rows = await o.store.listBranches(req.user!.org);
    return reply.send(BranchListResponseSchema.parse({ branches: rows.map(toBranchDto) }));
  });

  app.put<{ Params: { storeId: string } }>(`${BASE}/branches/:storeId`, pre, async (req, reply) => {
    const storeId = storeIdOf(req.params.storeId);
    if (storeId === null) return notFound(reply);
    const parsed = SaveBranchRequestSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, 'Validation Error', parsed.error.flatten());
    const body = parsed.data;
    if (body.regionId !== null && !(await o.store.regionExists(body.regionId))) {
      return bad(reply, 'Unknown region', { field: 'regionId' });
    }
    try {
      const saved = await o.store.saveBranchProfile({
        organizationId: req.user!.org,
        storeId,
        regionId: body.regionId,
        displayName: body.name,
        address: body.address || null,
        landmark: body.landmark || null,
        lat: body.location?.lat ?? null,
        lon: body.location?.lon ?? null,
        phone: body.phone || null,
        descriptionJson: body.description ? JSON.stringify(body.description) : null,
        isListed: body.isActive,
        temporarilyClosed: body.temporarilyClosed,
        nowMs: o.clock.nowMs(),
      });
      o.onEvent?.({ name: 'branch.profile_saved', organizationId: req.user!.org });
      return await reply.send(BranchResponseSchema.parse({ branch: toBranchDto(saved) }));
    } catch (err) {
      if (err instanceof DomainError && err.code === 'STORE_NOT_FOUND') return notFound(reply);
      throw err;
    }
  });

  app.put<{ Params: { storeId: string } }>(
    `${BASE}/branches/:storeId/hours`,
    pre,
    async (req, reply) => {
      const storeId = storeIdOf(req.params.storeId);
      if (storeId === null) return notFound(reply);
      const parsed = BranchHoursSchema.safeParse(req.body);
      if (!parsed.success) return bad(reply, 'Validation Error', parsed.error.flatten());
      try {
        const saved = await o.store.saveBranchHours({
          organizationId: req.user!.org,
          storeId,
          hoursJson: JSON.stringify(parsed.data),
          nowMs: o.clock.nowMs(),
        });
        o.onEvent?.({ name: 'branch.hours_saved', organizationId: req.user!.org });
        return await reply.send(BranchResponseSchema.parse({ branch: toBranchDto(saved) }));
      } catch (err) {
        if (err instanceof DomainError && err.code === 'STORE_NOT_FOUND') return notFound(reply);
        throw err;
      }
    },
  );
}
