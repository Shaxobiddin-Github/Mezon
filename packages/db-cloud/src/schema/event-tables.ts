import { index, text } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Product measurement events (active shop, time to first sale, 30-day retention, sign-ins).
 * One row per thing that happened, written by the server; reports are built from these rows
 * later, so the table only has to be complete and cheap to append to. No personal data: an
 * event points at an account or an organization by id and never carries a phone or a name.
 */
export const platformEvents = cloudSchemaRegistry.defineTable(
  { name: 'platform_events', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    /** Dotted name from the event registry: `account.signed_in`. */
    name: text('name').notNull(),
    /** When it happened; `created_at_ms` is when the server wrote it. */
    occurredAtMs: pgBigint('occurred_at_ms').notNull(),
    accountId: pgUuidV7('account_id'),
    eventOrganizationId: pgUuidV7('event_organization_id'),
    regionId: pgUuidV7('region_id'),
    /** `web`, `android`, `ios`, `pos` or `server`. */
    source: text('source').notNull().default('server'),
    /** Small JSON object, validated against the event's schema before it is stored. */
    propsJson: text('props_json').notNull().default('{}'),
  }),
  (self) => [
    index('idx_platform_events_name_time').on(self.name, self.occurredAtMs),
    index('idx_platform_events_org_time').on(self.eventOrganizationId, self.occurredAtMs),
    index('idx_platform_events_account_time').on(self.accountId, self.occurredAtMs),
  ],
);
