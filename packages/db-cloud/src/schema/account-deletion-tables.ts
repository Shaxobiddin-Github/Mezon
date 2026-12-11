import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * A person's request to delete their account (specification 12.15). The account keeps working
 * until `execute_after_ms`, so the request can be withdrawn; after that moment the personal data
 * is erased and the row stays as the record that it was asked for and done. One open request per
 * account. Isolated by account like the other `account_*` tables; the job that carries due
 * requests out finds them through a SECURITY DEFINER function (added by hand in the migration).
 */
export const accountDeletionRequests = cloudSchemaRegistry.defineTable(
  { name: 'account_deletion_requests', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    requestedAtMs: pgBigint('requested_at_ms').notNull(),
    executeAfterMs: pgBigint('execute_after_ms').notNull(),
    /** `web`, `android`, `ios`: where the person asked from. */
    source: text('source').notNull(),
    cancelledAtMs: pgBigint('cancelled_at_ms'),
    executedAtMs: pgBigint('executed_at_ms'),
  }),
  (self) => [
    index('idx_account_deletion_requests_account').on(self.accountId, self.requestedAtMs),
    uniqueIndex('uidx_account_deletion_requests_open')
      .on(self.accountId)
      .where(sql`${self.cancelledAtMs} IS NULL AND ${self.executedAtMs} IS NULL`),
    index('idx_account_deletion_requests_due')
      .on(self.executeAfterMs)
      .where(sql`${self.cancelledAtMs} IS NULL AND ${self.executedAtMs} IS NULL`),
    check(
      'chk_account_deletion_requests_end',
      sql`${self.cancelledAtMs} IS NULL OR ${self.executedAtMs} IS NULL`,
    ),
  ],
);
