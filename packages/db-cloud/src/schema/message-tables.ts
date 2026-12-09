import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Send log of specification section 12.2: one row per message the platform tried to send and
 * what became of it (sent, delivered, failed, held back by quiet hours, refused by a rule).
 *
 * The row says which text was sent (`template_key` and `locale`), not the words themselves: a
 * filled-in text may carry a login code or an address, and the wording in force at any moment
 * is already kept by the settings history. The recipient is an account id where there is one;
 * otherwise `recipient_key` is a hash of the address, and `address_hint` keeps only its last
 * characters for the support desk.
 */
export const messageLog = cloudSchemaRegistry.defineTable(
  { name: 'message_log', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    /** `security` (codes), `transactional` (orders, bills) or `marketing`. */
    category: text('category').notNull(),
    /** `sms`, `telegram`, `push` or `in_app`. */
    channel: text('channel').notNull(),
    /** Setting key of the template: `texts.login_code`. */
    templateKey: text('template_key').notNull(),
    locale: text('locale').notNull(),
    accountId: pgUuidV7('account_id'),
    /** `account:<id>` or `addr:<sha256>`; the weekly marketing limit counts by this. */
    recipientKey: text('recipient_key').notNull(),
    addressHint: text('address_hint').notNull().default(''),
    regionId: pgUuidV7('region_id'),
    status: text('status').notNull(),
    /** Why a message was held, refused or failed: `quiet_hours`, `weekly_cap`, ... */
    reason: text('reason'),
    /** A held marketing message may go at this moment at the earliest. */
    notBeforeMs: pgBigint('not_before_ms'),
    /** Set by the caller so a repeated request does not send the same message twice. */
    idempotencyKey: text('idempotency_key'),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    sentAtMs: pgBigint('sent_at_ms'),
    deliveredAtMs: pgBigint('delivered_at_ms'),
  }),
  (self) => [
    index('idx_message_log_recipient').on(self.recipientKey, self.category, self.createdAtMs),
    index('idx_message_log_created').on(self.createdAtMs),
    index('idx_message_log_provider').on(self.channel, self.providerMessageId),
    // A failed attempt frees the key, so the caller can try again.
    uniqueIndex('uq_message_log_idempotency')
      .on(self.idempotencyKey)
      .where(
        sql`${self.idempotencyKey} IS NOT NULL AND ${self.status} IN ('pending', 'sent', 'delivered')`,
      ),
    check(
      'chk_message_log_category',
      sql`${self.category} IN ('security', 'transactional', 'marketing')`,
    ),
    check(
      'chk_message_log_status',
      sql`${self.status} IN ('pending', 'sent', 'delivered', 'failed', 'held', 'rejected')`,
    ),
  ],
);
