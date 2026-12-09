import { sql } from 'drizzle-orm';
import { check, index, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Phase 0 settings mechanism. Numbers and choices the business has not decided yet are not
 * written in code: each one is a key with a default, and the platform overrides it here.
 *
 * The table is append-only: a change is a new row with its author and the moment it takes
 * effect, so the history of a value is the table itself and an old order can be explained by
 * the value that was in force then. The value in force for a scope is the latest row whose
 * `effective_from_ms` has passed and that was not cancelled. A row with `value_json` NULL
 * removes the override again (the scope falls back to its parent).
 *
 * Scopes: the whole platform, one region (inherited down the region tree), one organization or
 * one branch (`store`, a `cloud_stores` row). A branch value wins over its organization's.
 */
export const platformSettings = cloudSchemaRegistry.defineTable(
  { name: 'platform_settings', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    key: text('key').notNull(),
    scopeKind: text('scope_kind').notNull(),
    /** Region, organization or store id; NULL for the platform scope. */
    scopeId: pgUuidV7('scope_id'),
    valueJson: text('value_json'),
    effectiveFromMs: pgBigint('effective_from_ms').notNull(),
    /** Who made the change, e.g. `platform_admin:<id>` or `cli`. */
    changedBy: text('changed_by').notNull(),
    changedByName: text('changed_by_name').notNull(),
    note: text('note'),
    /** Second person who approved the change, where the key requires two people. */
    approvedBy: text('approved_by'),
    /** A change that has not taken effect yet may be cancelled; the row stays. */
    cancelledAtMs: pgBigint('cancelled_at_ms'),
    cancelledBy: text('cancelled_by'),
  }),
  (self) => [
    index('idx_platform_settings_lookup').on(
      self.key,
      self.scopeKind,
      self.scopeId,
      self.effectiveFromMs,
    ),
    check(
      'chk_platform_settings_key',
      sql`${self.key} ~ '^[a-z][a-z0-9_]*([.][a-z][a-z0-9_]*){1,5}$'`,
    ),
    check(
      'chk_platform_settings_scope',
      sql`${self.scopeKind} IN ('platform', 'region', 'organization', 'store') AND (${self.scopeKind} = 'platform') = (${self.scopeId} IS NULL)`,
    ),
  ],
);

/**
 * Provider credentials (SMS, payment, fiscal operator) entered from the panel. Only the
 * ciphertext is stored (AES-256-GCM, key from the server environment), and no API ever returns
 * the value: the panel sees "set / not set" and when it was changed.
 */
export const platformSecrets = cloudSchemaRegistry.defineTable(
  { name: 'platform_secrets', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    key: text('key').notNull(),
    scopeKind: text('scope_kind').notNull(),
    scopeId: pgUuidV7('scope_id'),
    /** `v1.<iv>.<tag>.<data>`, base64url parts. Empty string = removed. */
    ciphertext: text('ciphertext').notNull(),
    /** Counts changes, so a consumer can tell that the value was rotated. */
    version: integer('version').notNull().default(1),
    changedBy: text('changed_by').notNull(),
    changedByName: text('changed_by_name').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_platform_secrets_key_scope').on(
      self.key,
      self.scopeKind,
      sql`coalesce(${self.scopeId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    check(
      'chk_platform_secrets_key',
      sql`${self.key} ~ '^[a-z][a-z0-9_]*([.][a-z][a-z0-9_]*){1,5}$'`,
    ),
    check(
      'chk_platform_secrets_scope',
      sql`${self.scopeKind} IN ('platform', 'region', 'organization') AND (${self.scopeKind} = 'platform') = (${self.scopeId} IS NULL)`,
    ),
  ],
);
