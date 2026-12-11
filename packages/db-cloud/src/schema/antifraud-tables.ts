import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * The anti-fraud journal (specification section 12.11): one row each time an order trips a
 * rule. A row is a flag for a person to read and never blocks anything. Unchangeable: the
 * runtime role may only insert and read (grants are written by hand in the migration).
 */
export const antifraudFlags = cloudSchemaRegistry.defineTable(
  { name: 'antifraud_flags', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: pgUuidV7('order_id').notNull(),
    /** Rule key (`door_refusals`, ...): the list grows in code, so it is not an enum. */
    rule: text('rule').notNull(),
    /** The status the order had when the rule was tripped. */
    orderStatus: text('order_status').notNull(),
    customerPhone: text('customer_phone').notNull(),
    customerAccountId: pgUuidV7('customer_account_id'),
    /** What was counted (orders, or tiyin for a money rule) and the threshold in force then. */
    observed: pgBigint('observed').notNull(),
    threshold: pgBigint('threshold').notNull(),
  }),
  (self) => [
    // One order gets one row per rule, so a repeated check adds nothing.
    uniqueIndex('uidx_antifraud_flags_order_rule').on(self.organizationId, self.orderId, self.rule),
    index('idx_antifraud_flags_time').on(self.organizationId, self.createdAtMs),
    index('idx_antifraud_flags_phone').on(
      self.organizationId,
      self.customerPhone,
      self.createdAtMs,
    ),
    check('chk_antifraud_flags_rule', sql`${self.rule} ~ '^[a-z][a-z0-9_]{1,59}$'`),
  ],
);
