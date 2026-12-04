import { sql } from 'drizzle-orm';
import { boolean, check, doublePrecision, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Addresses and landmarks (specification 15.2). House numbers are unreliable in small towns, so
 * an address is free text plus a landmark, and the point on the map is optional.
 *
 * `customer_addresses` belongs to a person, not to an organization: `mezon_app` sees a row only
 * inside `withPgAccountContext` (policy added by hand in the migration). A deleted address is
 * archived, never removed, because an old order may still point at it.
 */
export const customerAddresses = cloudSchemaRegistry.defineTable(
  { name: 'customer_addresses', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    /** "Uy", "Ish", ... - whatever the customer typed. */
    label: text('label'),
    regionId: pgUuidV7('region_id'),
    /** Street, house, flat - as the customer wrote it. */
    addressText: text('address_text').notNull(),
    /** A row of `region_landmarks`, when the customer picked one from the list. */
    landmarkId: pgUuidV7('landmark_id'),
    /** Landmark in the customer's own words ("eski bozor ro'parasi"). */
    landmarkText: text('landmark_text'),
    entrance: text('entrance'),
    floor: text('floor'),
    apartment: text('apartment'),
    /** What the courier should know: door code, "call when you arrive". */
    courierNote: text('courier_note'),
    lat: doublePrecision('lat'),
    lon: doublePrecision('lon'),
    isDefault: boolean('is_default').notNull().default(false),
    lastUsedAtMs: pgBigint('last_used_at_ms'),
    archivedAtMs: pgBigint('archived_at_ms'),
  }),
  (self) => [
    index('idx_customer_addresses_account').on(self.accountId, self.archivedAtMs),
    uniqueIndex('uidx_customer_addresses_default')
      .on(self.accountId)
      .where(sql`${self.isDefault} AND ${self.archivedAtMs} IS NULL`),
    check(
      'chk_customer_addresses_point',
      sql`(${self.lat} IS NULL) = (${self.lon} IS NULL) AND (${self.lat} IS NULL OR (${self.lat} BETWEEN -90 AND 90 AND ${self.lon} BETWEEN -180 AND 180))`,
    ),
    check('chk_customer_addresses_text', sql`length(trim(${self.addressText})) BETWEEN 1 AND 300`),
  ],
);

/**
 * Landmarks everybody in a region knows: a bazaar, a school, a mosque, a bus stop. One shared
 * list per region; the same place is found whether it is typed in Latin, Cyrillic or Russian,
 * because `search_text` holds every name folded to one spelling (see `foldForSearch` in the
 * API). Platform data, isolated from tenants by the application layer.
 */
export const regionLandmarks = cloudSchemaRegistry.defineTable(
  { name: 'region_landmarks', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    regionId: pgUuidV7('region_id').notNull(),
    /** JSON object: {"uz-Latn": "...", "uz-Cyrl": "...", "ru": "..."}; at least one name. */
    nameJson: text('name_json').notNull(),
    /** JSON array of other names people use ("Eski bozor", "Старый базар"). */
    aliasesJson: text('aliases_json').notNull().default('[]'),
    /** Folded names and aliases, one per line. Written by the API, never by hand. */
    searchText: text('search_text').notNull(),
    /** Free category key: bazaar, school, mosque, hospital, ... */
    kind: text('kind').notNull().default('other'),
    lat: doublePrecision('lat'),
    lon: doublePrecision('lon'),
    /** `proposed` = sent by a customer, waiting for a staff member. */
    status: text('status').notNull().default('active'),
    /** Account that proposed or created the row. */
    createdByAccountId: pgUuidV7('created_by_account_id'),
    reviewedByAccountId: pgUuidV7('reviewed_by_account_id'),
    reviewedAtMs: pgBigint('reviewed_at_ms'),
  }),
  (self) => [
    index('idx_region_landmarks_region').on(self.regionId, self.status),
    check('chk_region_landmarks_status', sql`${self.status} IN ('active', 'proposed', 'hidden')`),
    check('chk_region_landmarks_kind', sql`${self.kind} ~ '^[a-z][a-z0-9_]{1,39}$'`),
    check('chk_region_landmarks_search', sql`length(${self.searchText}) BETWEEN 1 AND 2000`),
    check(
      'chk_region_landmarks_point',
      sql`(${self.lat} IS NULL) = (${self.lon} IS NULL) AND (${self.lat} IS NULL OR (${self.lat} BETWEEN -90 AND 90 AND ${self.lon} BETWEEN -180 AND 180))`,
    ),
  ],
);
