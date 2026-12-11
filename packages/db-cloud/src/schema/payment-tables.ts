import { sql } from 'drizzle-orm';
import { check, index, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Online payment transactions as the provider reports them. The money goes straight to the
 * merchant under the merchant's own contract, so the rows belong to the merchant (RLS). States
 * follow Payme's protocol and Click is mapped onto them: 1 created, 2 paid, -1 cancelled before
 * payment, -2 cancelled after payment (refund).
 */
export const paymentTransactions = cloudSchemaRegistry.defineTable(
  { name: 'payment_transactions', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    /** A short whole number for providers whose protocol wants a numeric id (Click). */
    seqNo: integer('seq_no').generatedAlwaysAsIdentity().notNull(),
    provider: text('provider').notNull(),
    environment: text('environment').notNull(),
    /** The transaction id in the provider's system. */
    providerTransactionId: text('provider_transaction_id').notNull(),
    orderId: pgUuidV7('order_id').notNull(),
    amountTiyin: pgBigint('amount_tiyin').notNull(),
    state: integer('state').notNull(),
    reason: integer('reason'),
    /** When the provider created it (the provider's clock). */
    providerTimeMs: pgBigint('provider_time_ms').notNull(),
    performedAtMs: pgBigint('performed_at_ms'),
    cancelledAtMs: pgBigint('cancelled_at_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_payment_transactions_provider_id').on(
      self.organizationId,
      self.provider,
      self.environment,
      self.providerTransactionId,
    ),
    // An order is a one-time invoice: at most one transaction that is waiting or paid.
    uniqueIndex('uidx_payment_transactions_one_live')
      .on(self.organizationId, self.orderId)
      .where(sql`${self.state} IN (1, 2)`),
    index('idx_payment_transactions_time').on(
      self.organizationId,
      self.provider,
      self.environment,
      self.providerTimeMs,
    ),
    uniqueIndex('uidx_payment_transactions_seq_no').on(self.seqNo),
    check('chk_payment_transactions_provider', sql`${self.provider} IN ('payme', 'click')`),
    check('chk_payment_transactions_environment', sql`${self.environment} IN ('sandbox', 'live')`),
    check('chk_payment_transactions_state', sql`${self.state} IN (1, 2, -1, -2)`),
    check('chk_payment_transactions_amount', sql`${self.amountTiyin} > 0`),
  ],
);
