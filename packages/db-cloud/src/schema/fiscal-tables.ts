import { sql } from 'drizzle-orm';
import { check, index, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Receipts waiting to be registered with a fiscal register (a virtual cash register of a
 * provider). A background worker has to see the due rows of every merchant at once, so this is
 * a platform table like the courier search (policies are written by hand in the migration);
 * every read on behalf of a merchant filters by `organization_id` in the store.
 *
 * A row is never deleted: `done` keeps the fiscal sign, `failed` keeps the last error and can
 * be put back in the queue.
 */
export const fiscalReceiptQueue = cloudSchemaRegistry.defineTable(
  { name: 'fiscal_receipt_queue', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    organizationId: pgUuidV7('organization_id').notNull(),
    kind: text('kind').notNull(),
    orderId: pgUuidV7('order_id').notNull(),
    /** The online payment this receipt is for, when there is one. */
    paymentTransactionId: pgUuidV7('payment_transaction_id'),
    /** For a refund: the sale receipt being returned. */
    originalReceiptId: pgUuidV7('original_receipt_id'),
    /** Names the business event; the same event is queued once however often it is reported. */
    idempotencyKey: text('idempotency_key').notNull(),
    /** The register and environment chosen when the receipt was queued. */
    provider: text('provider').notNull(),
    environment: text('environment').notNull(),
    /** The receipt as the adapter gets it (lines, totals, how it was paid), JSON. */
    payloadJson: text('payload_json').notNull(),
    state: text('state').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAtMs: pgBigint('next_attempt_at_ms').notNull(),
    /** A worker holds the row until this moment; a crashed worker's row frees itself. */
    leaseUntilMs: pgBigint('lease_until_ms'),
    lastErrorCode: text('last_error_code'),
    lastErrorMessage: text('last_error_message'),
    /** What the register answered (fiscal sign, receipt number, QR link), JSON. */
    resultJson: text('result_json'),
    doneAtMs: pgBigint('done_at_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_fiscal_receipt_queue_key').on(self.organizationId, self.idempotencyKey),
    index('idx_fiscal_receipt_queue_due').on(self.state, self.nextAttemptAtMs),
    index('idx_fiscal_receipt_queue_order').on(self.organizationId, self.orderId),
    check('chk_fiscal_receipt_queue_kind', sql`${self.kind} IN ('sale', 'refund')`),
    check('chk_fiscal_receipt_queue_state', sql`${self.state} IN ('pending', 'done', 'failed')`),
    check('chk_fiscal_receipt_queue_environment', sql`${self.environment} IN ('sandbox', 'live')`),
    check('chk_fiscal_receipt_queue_attempts', sql`${self.attempts} >= 0`),
    check(
      'chk_fiscal_receipt_queue_refund',
      sql`(${self.kind} = 'refund') = (${self.originalReceiptId} IS NOT NULL)`,
    ),
  ],
);
