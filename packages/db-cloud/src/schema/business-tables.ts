import { sql } from 'drizzle-orm';
import { boolean, check, doublePrecision, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Phase 0 business core. A business type is a template made of modules, not separate code, so
 * the platform can add "barbershop" or "pharmacy" without a release. The table is platform data:
 * `mezon_app` may only read it (grant added by hand in the migration).
 */
export const businessTypes = cloudSchemaRegistry.defineTable(
  { name: 'business_types', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    key: text('key').notNull(),
    /** JSON object: {"uz-Latn": "...", "uz-Cyrl": "...", "ru": "..."}. */
    nameJson: text('name_json').notNull(),
    /** JSON array of module keys this type allows. */
    modulesJson: text('modules_json').notNull(),
    /** JSON array of document kinds a merchant must upload before approval. */
    requiredDocumentsJson: text('required_documents_json').notNull().default('[]'),
    /**
     * Stage 10: JSON object {settingKey: value} written to a merchant's own settings when it picks
     * this type (only keys the merchant has not set itself), e.g. a barbershop opens booking.
     */
    settingsPresetJson: text('settings_preset_json').notNull().default('{}'),
    sortOrder: integer('sort_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
  }),
  (self) => [
    uniqueIndex('uidx_business_types_key').on(self.key),
    check('chk_business_types_key', sql`${self.key} ~ '^[a-z][a-z0-9_]{1,39}$'`),
  ],
);

/** What kind of business an organization is and which modules it has switched on. */
export const merchantProfiles = cloudSchemaRegistry.defineTable(
  { name: 'merchant_profiles', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    businessTypeKey: text('business_type_key').notNull(),
    status: text('status').notNull().default('application'),
    /** JSON array: a subset of the business type's modules. */
    modulesJson: text('modules_json').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_merchant_profiles_org').on(self.organizationId),
    check(
      'chk_merchant_profiles_status',
      sql`${self.status} IN ('application', 'approved', 'suspended')`,
    ),
  ],
);

/**
 * Marketplace side of a store. A branch IS a `cloud_stores` row (the kassa keeps owning it);
 * this table only adds what a customer needs to see: where it is and when it is open.
 */
export const branchProfiles = cloudSchemaRegistry.defineTable(
  { name: 'branch_profiles', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    storeId: pgUuidV7('store_id').notNull(),
    regionId: pgUuidV7('region_id'),
    /** Name shown to customers; the kassa's own store name is not touched. */
    displayName: text('display_name').notNull(),
    address: text('address'),
    /** Free-text landmark: house numbers are unreliable in small towns. */
    landmark: text('landmark'),
    lat: doublePrecision('lat'),
    lon: doublePrecision('lon'),
    phone: text('phone'),
    descriptionJson: text('description_json'),
    /** Shown in the marketplace at all. */
    isListed: boolean('is_listed').notNull().default(true),
    temporarilyClosed: boolean('temporarily_closed').notNull().default(false),
    /** JSON: {"weekly": [...], "special": [...]} in the shape of the contract's BranchHours. */
    hoursJson: text('hours_json').notNull().default('{"weekly":[],"special":[]}'),
    hoursUpdatedAtMs: pgBigint('hours_updated_at_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_branch_profiles_store').on(self.organizationId, self.storeId),
    check(
      'chk_branch_profiles_point',
      sql`(${self.lat} IS NULL) = (${self.lon} IS NULL) AND (${self.lat} IS NULL OR (${self.lat} BETWEEN -90 AND 90 AND ${self.lon} BETWEEN -180 AND 180))`,
    ),
    check('chk_branch_profiles_name', sql`length(trim(${self.displayName})) BETWEEN 1 AND 100`),
  ],
);
