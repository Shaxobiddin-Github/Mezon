import { sql } from 'drizzle-orm';
import { check, index, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * A customer's rating of a delivered order (specification section 12.1): one for the merchant
 * and one for the courier, each given once. Belongs to the merchant's organization (RLS). A
 * rating is never deleted: a moderator hides it, and the rated side may appeal against it.
 */
export const deliveryRatings = cloudSchemaRegistry.defineTable(
  { name: 'delivery_ratings', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: pgUuidV7('order_id').notNull(),
    /** Who is rated: the `merchant` or the `courier` of the order. */
    target: text('target').notNull(),
    /** The merchant's organization id, or the courier's account id. */
    targetId: pgUuidV7('target_id').notNull(),
    stars: integer('stars').notNull(),
    comment: text('comment'),
    authorAccountId: pgUuidV7('author_account_id'),
    hiddenAtMs: pgBigint('hidden_at_ms'),
    hiddenBy: text('hidden_by'),
    hiddenReason: text('hidden_reason'),
    /** Null until the rated side appeals; then `open`, `upheld` or `rejected`. */
    appealStatus: text('appeal_status'),
    appealNote: text('appeal_note'),
    appealBy: text('appeal_by'),
    appealAtMs: pgBigint('appeal_at_ms'),
    appealResolvedAtMs: pgBigint('appeal_resolved_at_ms'),
    appealResolvedBy: text('appeal_resolved_by'),
  }),
  (self) => [
    uniqueIndex('uq_delivery_ratings_order_target').on(
      self.organizationId,
      self.orderId,
      self.target,
    ),
    index('idx_delivery_ratings_target').on(self.target, self.targetId, self.createdAtMs),
    index('idx_delivery_ratings_appeal').on(self.appealStatus, self.appealAtMs),
    check('chk_delivery_ratings_target', sql`${self.target} IN ('merchant', 'courier')`),
    check('chk_delivery_ratings_stars', sql`${self.stars} BETWEEN 1 AND 5`),
    check(
      'chk_delivery_ratings_appeal',
      sql`${self.appealStatus} IS NULL OR ${self.appealStatus} IN ('open', 'upheld', 'rejected')`,
    ),
  ],
);

/**
 * Running totals of the visible ratings of one merchant or one courier. A courier works for
 * many merchants, so the totals sit outside any one organization; they change in the same
 * transaction as the rating they count.
 */
export const ratingAggregates = cloudSchemaRegistry.defineTable(
  { name: 'rating_aggregates', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    target: text('target').notNull(),
    targetId: pgUuidV7('target_id').notNull(),
    ratingCount: integer('rating_count').notNull().default(0),
    starsSum: integer('stars_sum').notNull().default(0),
  }),
  (self) => [
    uniqueIndex('uq_rating_aggregates_target').on(self.target, self.targetId),
    check('chk_rating_aggregates_target', sql`${self.target} IN ('merchant', 'courier')`),
    check(
      'chk_rating_aggregates_totals',
      sql`${self.ratingCount} >= 0 AND ${self.starsSum} BETWEEN ${self.ratingCount} AND ${self.ratingCount} * 5`,
    ),
  ],
);
