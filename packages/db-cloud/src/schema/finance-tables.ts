import { sql } from 'drizzle-orm';
import { check, index, text } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * A payment out of the risk fund (specification 14.2). The request is a row here; the money moves
 * only when it is approved, as one posting in `ledger_entries` (`risk_fund:payout:<id>`). Platform
 * data: only the platform panel's database role can read or write it.
 */
export const riskFundPayouts = cloudSchemaRegistry.defineTable(
  { name: 'risk_fund_payouts', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    status: text('status').notNull().default('requested'),
    amountTiyin: pgBigint('amount_tiyin').notNull(),
    /** Who receives the money: a courier, a merchant or a customer. */
    recipientKind: text('recipient_kind').notNull(),
    /** A courier's account id or a merchant's organization id; null for a customer. */
    recipientId: pgUuidV7('recipient_id'),
    orderId: pgUuidV7('order_id'),
    regionId: pgUuidV7('region_id'),
    reason: text('reason').notNull(),
    requestedBy: text('requested_by').notNull(),
    requestedAtMs: pgBigint('requested_at_ms').notNull(),
    /** The staff member who approved or rejected. */
    decidedBy: text('decided_by'),
    decidedAtMs: pgBigint('decided_at_ms'),
    decisionNote: text('decision_note'),
  }),
  (self) => [
    index('idx_risk_fund_payouts_status').on(self.status, self.requestedAtMs),
    check(
      'chk_risk_fund_payouts_status',
      sql`${self.status} IN ('requested', 'approved', 'rejected')`,
    ),
    check('chk_risk_fund_payouts_amount', sql`${self.amountTiyin} > 0`),
    check(
      'chk_risk_fund_payouts_recipient',
      sql`(${self.recipientKind} IN ('courier', 'merchant') AND ${self.recipientId} IS NOT NULL) OR (${self.recipientKind} = 'customer' AND ${self.recipientId} IS NULL)`,
    ),
    check('chk_risk_fund_payouts_reason', sql`length(btrim(${self.reason})) > 0`),
    check(
      'chk_risk_fund_payouts_decision',
      sql`(${self.status} = 'requested') = (${self.decidedBy} IS NULL) AND (${self.decidedBy} IS NULL) = (${self.decidedAtMs} IS NULL)`,
    ),
  ],
);
