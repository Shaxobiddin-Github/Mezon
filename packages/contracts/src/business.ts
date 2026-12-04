import { z } from 'zod';
import {
  EpochMsSchema,
  GeoPointSchema,
  LocalizedTextSchema,
  ServiceTypeSchema,
} from './platform-common.js';

/**
 * Phase 0 business core, the same for every kind of small business. A business type is
 * not separate code: it is a template made of modules, so a new type is created in the
 * platform panel without a release.
 */

export const BusinessModuleSchema = z.enum([
  'goods_stock',
  'prepared_food',
  'food_court',
  'pharmacy',
  'booking',
  'table_booking',
  'delivery',
  'pickup',
  'custom_order',
  // Stage 10: modules built in V2 stages 5–9 (each one is real code: a module without code would
  // switch nothing on, so a new module still comes with a release; a new business TYPE does not).
  'kitchen',
  'weight_goods',
  'own_couriers',
  'b2b',
  'licensed_goods',
]);
export type BusinessModule = z.infer<typeof BusinessModuleSchema>;

const TemplateKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

export const BusinessTypeDtoSchema = z.object({
  key: TemplateKeySchema,
  name: LocalizedTextSchema,
  modules: z.array(BusinessModuleSchema),
  /** Document kinds a merchant of this type must upload before approval. */
  requiredDocuments: z.array(z.string().min(1).max(60)),
  /** Stage 10: merchant settings written when a merchant picks the type (keys it has not set). */
  settingsPreset: z.record(z.string(), z.unknown()),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
});
export type BusinessTypeDto = z.infer<typeof BusinessTypeDtoSchema>;

export const SaveBusinessTypeRequestSchema = z.strictObject({
  key: TemplateKeySchema,
  name: LocalizedTextSchema,
  modules: z.array(BusinessModuleSchema).min(1).max(BusinessModuleSchema.options.length),
  requiredDocuments: z.array(z.string().trim().min(1).max(60)).max(20),
  settingsPreset: z.record(z.string().max(80), z.unknown()).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  isActive: z.boolean(),
});
export type SaveBusinessTypeRequestDto = z.infer<typeof SaveBusinessTypeRequestSchema>;

/** A merchant applies, the platform approves; a suspended one finishes active orders only. */
export const MerchantStatusSchema = z.enum(['application', 'approved', 'suspended']);
export type MerchantStatus = z.infer<typeof MerchantStatusSchema>;

export const MerchantProfileDtoSchema = z.object({
  organizationId: z.string().uuid(),
  businessTypeKey: TemplateKeySchema,
  status: MerchantStatusSchema,
  /** Modules actually switched on; a subset of what the business type allows. */
  modules: z.array(BusinessModuleSchema),
  updatedAtMs: EpochMsSchema,
});
export type MerchantProfileDto = z.infer<typeof MerchantProfileDtoSchema>;

const MINUTES_PER_DAY = 1440;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

/**
 * Working time is stored as "start + duration", never "from–to", so a shift that runs
 * past midnight (22:00–02:00) is one interval and the day boundary is not a special case.
 */
const HoursIntervalShape = {
  /** Minutes from local midnight, 0–1439. */
  startMinute: z
    .number()
    .int()
    .min(0)
    .max(MINUTES_PER_DAY - 1),
  /** 1 minute to 24 hours. */
  durationMinutes: z.number().int().min(1).max(MINUTES_PER_DAY),
};

export const WeeklyHoursEntrySchema = z.strictObject({
  /** ISO weekday: 1 = Monday … 7 = Sunday. The day the interval starts on. */
  weekday: z.number().int().min(1).max(7),
  ...HoursIntervalShape,
  /** Null applies to every service type; a specific type overrides it. */
  serviceType: ServiceTypeSchema.nullable(),
});
export type WeeklyHoursEntryDto = z.infer<typeof WeeklyHoursEntrySchema>;

/** A break is expressed as two intervals on the same day, not as a separate field. */
export function weeklyHoursOverlap(entries: readonly WeeklyHoursEntryDto[]): boolean {
  const byService = new Map<string, { start: number; end: number }[]>();
  for (const entry of entries) {
    const start = (entry.weekday - 1) * MINUTES_PER_DAY + entry.startMinute;
    const key = entry.serviceType ?? '*';
    const list = byService.get(key) ?? [];
    list.push({ start, end: start + entry.durationMinutes });
    byService.set(key, list);
  }
  for (const list of byService.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i += 1) {
      if (list[i].start < list[i - 1].end) {
        return true;
      }
    }
    // Sunday night wraps into Monday morning.
    const first = list[0];
    const last = list[list.length - 1];
    if (first && last && list.length > 1 && last.end - MINUTES_PER_WEEK > first.start) {
      return true;
    }
  }
  return false;
}

const IsoDateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);

/** Holiday or special day: replaces the weekly schedule for that date. */
export const SpecialDayHoursSchema = z.strictObject({
  date: IsoDateSchema,
  /** Empty means closed all day. */
  intervals: z.array(z.strictObject(HoursIntervalShape)).max(6),
  serviceType: ServiceTypeSchema.nullable(),
  note: z.string().trim().max(200).optional(),
});
export type SpecialDayHoursDto = z.infer<typeof SpecialDayHoursSchema>;

export const BranchHoursSchema = z
  .strictObject({
    weekly: z.array(WeeklyHoursEntrySchema).max(84),
    special: z.array(SpecialDayHoursSchema).max(120),
  })
  .refine((hours) => !weeklyHoursOverlap(hours.weekly), {
    message: 'Working hours overlap',
    path: ['weekly'],
  });
export type BranchHoursDto = z.infer<typeof BranchHoursSchema>;

export const BranchDtoSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  regionId: z.string().uuid().nullable(),
  name: z.string(),
  address: z.string().nullable(),
  /** Free-text landmark: house numbers are unreliable in small towns. */
  landmark: z.string().nullable(),
  location: GeoPointSchema.nullable(),
  phone: z.string().nullable(),
  description: LocalizedTextSchema.nullable(),
  isActive: z.boolean(),
  /** "Temporarily closed" switch; hours stay as they are. */
  temporarilyClosed: z.boolean(),
  hours: BranchHoursSchema,
  createdAtMs: EpochMsSchema,
  updatedAtMs: EpochMsSchema,
});
export type BranchDto = z.infer<typeof BranchDtoSchema>;

export const SaveBranchRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  regionId: z.string().uuid().nullable(),
  address: z.string().trim().max(300).nullable(),
  landmark: z.string().trim().max(300).nullable(),
  location: GeoPointSchema.nullable(),
  phone: z.string().trim().max(20).nullable(),
  description: LocalizedTextSchema.nullable(),
  isActive: z.boolean(),
  temporarilyClosed: z.boolean(),
});
export type SaveBranchRequestDto = z.infer<typeof SaveBranchRequestSchema>;

export const BranchResponseSchema = z.object({ branch: BranchDtoSchema });
export const BranchListResponseSchema = z.object({ branches: z.array(BranchDtoSchema) });
/**
 * Stage 10: what a module is, as the server describes it: its name and the cabinet sections it
 * opens. The cabinet shows a section only when one of the merchant's modules opens it.
 */
export const BusinessModuleInfoSchema = z.object({
  key: BusinessModuleSchema,
  name: LocalizedTextSchema,
  cabinetTabs: z.array(z.string()),
});
export type BusinessModuleInfoDto = z.infer<typeof BusinessModuleInfoSchema>;

export const BusinessTypeListResponseSchema = z.object({
  businessTypes: z.array(BusinessTypeDtoSchema),
  moduleCatalog: z.array(BusinessModuleInfoSchema).optional(),
});
export type BusinessTypeListResponseDto = z.infer<typeof BusinessTypeListResponseSchema>;

export const MerchantProfileResponseSchema = z.object({
  profile: MerchantProfileDtoSchema.nullable(),
  /** Settings the chosen type wrote for the merchant on this save (keys). */
  appliedSettings: z.array(z.string()).optional(),
});
export type MerchantProfileResponseDto = z.infer<typeof MerchantProfileResponseSchema>;

export const SaveMerchantProfileRequestSchema = z.strictObject({
  businessTypeKey: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  modules: z.array(BusinessModuleSchema).min(1).max(BusinessModuleSchema.options.length),
});
export type SaveMerchantProfileRequestDto = z.infer<typeof SaveMerchantProfileRequestSchema>;
