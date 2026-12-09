import { sql } from 'drizzle-orm';
import { check, index, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * The money journal of the delivery platform (specification 5.4): double entry, append-only.
 * Every posting is a group of lines that sums to zero, and a posting key can be written only
 * once, so an order is never counted twice. Platform data: a driver's money crosses merchants.
 */
export const ledgerEntries = cloudSchemaRegistry.defineTable(
  { name: 'ledger_entries', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    /** What the posting is about, for example `order:<id>:delivered`. */
    postingKey: text('posting_key').notNull(),
    lineNo: integer('line_no').notNull(),
    orderId: pgUuidV7('order_id'),
    account: text('account').notNull(),
    /** Whose account: a courier's account id or a merchant's organization id; null for the platform's own. */
    ownerId: pgUuidV7('owner_id'),
    /** Whole tiyin; positive means the account holds more after the line. */
    amountTiyin: pgBigint('amount_tiyin').notNull(),
    /** Local calendar day the money moved on, `YYYY-MM-DD`. */
    businessDay: text('business_day').notNull(),
    occurredAtMs: pgBigint('occurred_at_ms').notNull(),
    memo: text('memo'),
  }),
  (self) => [
    uniqueIndex('uidx_ledger_entries_posting_line').on(self.postingKey, self.lineNo),
    index('idx_ledger_entries_owner_day').on(self.ownerId, self.businessDay, self.account),
    index('idx_ledger_entries_order').on(self.orderId),
    check('chk_ledger_entries_amount', sql`${self.amountTiyin} <> 0`),
    check('chk_ledger_entries_day', sql`${self.businessDay} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check(
      'chk_ledger_entries_account',
      sql`${self.account} IN ('customer', 'courier_cash', 'courier_balance', 'merchant_cash', 'merchant_account', 'platform_income', 'risk_fund', 'office_cash', 'bank')`,
    ),
  ],
);

/** A courier's day, counted and closed. A closed day is a fact: it is never rewritten. */
export const ledgerDayClosings = cloudSchemaRegistry.defineTable(
  { name: 'ledger_day_closings', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    courierAccountId: pgUuidV7('courier_account_id').notNull(),
    businessDay: text('business_day').notNull(),
    collectedTiyin: pgBigint('collected_tiyin').notNull(),
    paidToMerchantsTiyin: pgBigint('paid_to_merchants_tiyin').notNull(),
    handedOverTiyin: pgBigint('handed_over_tiyin').notNull(),
    keptTiyin: pgBigint('kept_tiyin').notNull(),
    platformFeesTiyin: pgBigint('platform_fees_tiyin').notNull(),
    closedBy: text('closed_by').notNull(),
    closedAtMs: pgBigint('closed_at_ms').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_ledger_day_closings_once').on(self.courierAccountId, self.businessDay),
    // A day closes only when every tiyin collected is accounted for.
    check(
      'chk_ledger_day_closings_zero',
      sql`${self.collectedTiyin} - ${self.paidToMerchantsTiyin} - ${self.handedOverTiyin} - ${self.keptTiyin} = 0`,
    ),
  ],
);
