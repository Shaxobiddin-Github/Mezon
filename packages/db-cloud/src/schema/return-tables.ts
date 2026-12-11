import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * A request to return or exchange a delivered order (specification 12.4). The merchant answers
 * first, then a dispatcher decides; an approved request is a fact and is not changed again.
 * Belongs to the merchant's organization (RLS).
 */
export const deliveryReturns = cloudSchemaRegistry.defineTable(
  { name: 'delivery_returns', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: pgUuidV7('order_id').notNull(),
    regionId: pgUuidV7('region_id'),
    /** The support ticket the request was opened as, when the ticket module is in use. */
    ticketId: pgUuidV7('ticket_id'),
    /** Money back, or the same goods again. */
    kind: text('kind').notNull(),
    /** Reason key from the settings list; the list may change, so this is not an enum. */
    reason: text('reason').notNull(),
    status: text('status').notNull().default('requested'),
    requestedByKind: text('requested_by_kind').notNull(),
    requestedById: text('requested_by_id'),
    customerNote: text('customer_note'),
    photoRefs: text('photo_refs').array().notNull(),
    /** What the customer gets back. Proposed when requested, final once approved. */
    goodsRefundTiyin: pgBigint('goods_refund_tiyin').notNull(),
    deliveryRefundTiyin: pgBigint('delivery_refund_tiyin').notNull(),
    /** Who bears the refund: by the reason's rule first, a dispatcher may change it. */
    payer: text('payer').notNull(),
    merchantDecision: text('merchant_decision'),
    merchantDecidedBy: text('merchant_decided_by'),
    merchantDecidedAtMs: pgBigint('merchant_decided_at_ms'),
    merchantNote: text('merchant_note'),
    /** Who closed the request: a dispatcher, or the merchant where no second look is required. */
    decidedByKind: text('decided_by_kind'),
    decidedBy: text('decided_by'),
    decidedAtMs: pgBigint('decided_at_ms'),
    decisionNote: text('decision_note'),
  }),
  (self) => [
    index('idx_delivery_returns_org_status').on(self.organizationId, self.status, self.createdAtMs),
    index('idx_delivery_returns_status').on(self.status, self.createdAtMs),
    // One request per order, unless the earlier one was refused.
    uniqueIndex('uidx_delivery_returns_one_live')
      .on(self.orderId)
      .where(sql`${self.status} <> 'rejected'`),
    check('chk_delivery_returns_kind', sql`${self.kind} IN ('refund', 'exchange')`),
    check('chk_delivery_returns_reason', sql`${self.reason} ~ '^[a-z][a-z0-9_]{1,39}$'`),
    check(
      'chk_delivery_returns_status',
      sql`${self.status} IN ('requested', 'merchant_approved', 'merchant_rejected', 'approved', 'rejected')`,
    ),
    check(
      'chk_delivery_returns_requested_by',
      sql`${self.requestedByKind} IN ('customer', 'merchant', 'courier', 'operator', 'dispatcher')`,
    ),
    check('chk_delivery_returns_payer', sql`${self.payer} IN ('merchant', 'courier', 'risk_fund')`),
    check(
      'chk_delivery_returns_money',
      sql`${self.goodsRefundTiyin} >= 0 AND ${self.deliveryRefundTiyin} >= 0`,
    ),
    check(
      'chk_delivery_returns_merchant_decision',
      sql`${self.merchantDecision} IS NULL OR ${self.merchantDecision} IN ('approved', 'rejected')`,
    ),
    check(
      'chk_delivery_returns_decided',
      sql`(${self.status} IN ('approved', 'rejected')) = (${self.decidedAtMs} IS NOT NULL)`,
    ),
  ],
);
