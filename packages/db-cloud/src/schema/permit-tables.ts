import { sql } from 'drizzle-orm';
import { boolean, check, index, text } from 'drizzle-orm/pg-core';
import { pgBigint } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Stage 8: the merchant's trade permits (alcohol, tobacco, pharmacy …). Cloud-only (`LOCAL`),
 * organization-scoped under RLS. A product whose sale rules name a licence kind is sold online
 * only while a permit of that kind is in force for the branch (when the platform requires it).
 * `store_id` null = every branch. Not to be confused with `cloud_licences` (Guzar subscription).
 */
export const cloudTradePermits = cloudSchemaRegistry.defineTable(
  { name: 'cloud_trade_permits', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    kind: text('kind').notNull(),
    number: text('number').notNull(),
    issuedBy: text('issued_by'),
    storeId: text('store_id'),
    validFromMs: pgBigint('valid_from_ms').notNull(),
    /** Null = without an end date. */
    validUntilMs: pgBigint('valid_until_ms'),
    note: text('note'),
    isRevoked: boolean('is_revoked').notNull().default(false),
  }),
  (self) => [
    index('idx_cloud_trade_permits_kind').on(self.organizationId, self.kind),
    check('chk_cloud_trade_permits_kind', sql`${self.kind} ~ '^[a-z0-9_]{1,40}$'`),
    check('chk_cloud_trade_permits_number', sql`length(trim(${self.number})) BETWEEN 1 AND 80`),
    check(
      'chk_cloud_trade_permits_range',
      sql`${self.validUntilMs} IS NULL OR ${self.validUntilMs} > ${self.validFromMs}`,
    ),
  ],
);
