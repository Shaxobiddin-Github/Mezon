import { z } from 'zod';

/**
 * Phase 0 platform foundation: wire rules shared by every `/api/v1` endpoint (unified
 * account, business core, delivery). Additive only: nothing here changes the existing
 * hub, cabinet or shop contracts.
 */

/** Every new endpoint lives under a versioned prefix; a breaking change needs `/api/v2`. */
export const API_V1_PREFIX = '/api/v1';

/**
 * Duplicate-request protection. A client sends the same key when it retries a request
 * (slow network, double tap); the server executes one key once and replays the stored
 * answer. Mandatory on order, payment and status-change requests.
 */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';
export const IdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,64}$/, 'Use 16-64 letters, digits, "_" or "-"');

/** Interface languages. `uz-Latn` is the primary one and the only mandatory text. */
export const PlatformLocaleSchema = z.enum(['uz-Latn', 'uz-Cyrl', 'ru']);
export type PlatformLocale = z.infer<typeof PlatformLocaleSchema>;

const LocalizedLine = z.string().trim().min(1).max(500);
export const LocalizedTextSchema = z.strictObject({
  'uz-Latn': LocalizedLine,
  'uz-Cyrl': LocalizedLine.optional(),
  ru: LocalizedLine.optional(),
});
export type LocalizedTextDto = z.infer<typeof LocalizedTextSchema>;

/**
 * All timestamps are set by the server, in epoch milliseconds. An event queued offline
 * carries the device clock only as extra evidence; the server adds its own receive time.
 */
export const EpochMsSchema = z.number().int().nonnegative();
export const ClientEventTimeSchema = z.strictObject({
  clientAtMs: EpochMsSchema,
});

/** WGS-84 point. */
export const GeoPointSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});
export type GeoPointDto = z.infer<typeof GeoPointSchema>;

/**
 * Region tree: country → viloyat → tuman/shahar → mahalla/qishloq. Tariffs, module
 * flags, working hours of dispatchers and staff scope all hang off a region.
 */
export const RegionKindSchema = z.enum(['country', 'province', 'district', 'locality']);
export type RegionKind = z.infer<typeof RegionKindSchema>;

/** A region is opened step by step; only `open` serves real customers. */
export const RegionStatusSchema = z.enum(['draft', 'test', 'open', 'paused']);
export type RegionStatus = z.infer<typeof RegionStatusSchema>;

export const RegionDtoSchema = z.object({
  id: z.string().uuid(),
  parentId: z.string().uuid().nullable(),
  kind: RegionKindSchema,
  code: z.string().min(1).max(40),
  name: LocalizedTextSchema,
  status: RegionStatusSchema,
});
export type RegionDto = z.infer<typeof RegionDtoSchema>;

/** What a merchant offers; working hours and tariffs may differ per service type. */
export const ServiceTypeSchema = z.enum(['delivery', 'pickup', 'booking']);
export type ServiceType = z.infer<typeof ServiceTypeSchema>;

/**
 * A module or service type is switched on per region, per organization or per account
 * group, so a new feature is first tried in one shop.
 */
export const FeatureFlagScopeSchema = z.enum(['platform', 'region', 'organization', 'group']);
export const FeatureFlagDtoSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_.]{1,59}$/),
  scope: FeatureFlagScopeSchema,
  /** Null only for the `platform` scope. */
  scopeId: z.string().uuid().nullable(),
  enabled: z.boolean(),
});
export type FeatureFlagDto = z.infer<typeof FeatureFlagDtoSchema>;

/** Client kinds that talk to `/api/v1`. The POS hub is never force-updated: it works offline. */
export const ClientPlatformSchema = z.enum(['web', 'android', 'ios', 'pos']);
export type ClientPlatform = z.infer<typeof ClientPlatformSchema>;

const AppVersionSchema = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/, 'Use MAJOR.MINOR.PATCH');

/** Sent by an app on every start; thresholds live on the server. */
export const AppVersionCheckRequestSchema = z.strictObject({
  platform: ClientPlatformSchema,
  version: AppVersionSchema,
});
export type AppVersionCheckRequestDto = z.infer<typeof AppVersionCheckRequestSchema>;

export const AppVersionStatusSchema = z.enum(['ok', 'update_recommended', 'update_required']);
export const AppVersionCheckResponseSchema = z.object({
  status: AppVersionStatusSchema,
  minSupportedVersion: AppVersionSchema,
  latestVersion: AppVersionSchema,
  serverTimeMs: EpochMsSchema,
});
export type AppVersionCheckResponseDto = z.infer<typeof AppVersionCheckResponseSchema>;
