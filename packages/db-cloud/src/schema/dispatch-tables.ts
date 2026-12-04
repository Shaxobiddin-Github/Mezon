import { sql } from 'drizzle-orm';
import { check, doublePrecision, index, integer, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Where a courier is and whether the courier takes orders now. A platform driver serves many
 * merchants, so this is platform data, not a tenant's (policies are written by hand in the
 * migration). Only the last point is kept here; the track of an order is a separate concern.
 */
export const courierPresence = cloudSchemaRegistry.defineTable(
  { name: 'courier_presence', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    /** Set for a merchant's own courier: that merchant is offered to first. */
    employerOrganizationId: pgUuidV7('employer_organization_id'),
    status: text('status').notNull().default('offline'),
    transport: text('transport').notNull().default('car'),
    lat: doublePrecision('lat'),
    lon: doublePrecision('lon'),
    locationAtMs: pgBigint('location_at_ms'),
    /** Since when the courier has had no order; the longest idle goes first on a tie. */
    idleSinceMs: pgBigint('idle_since_ms').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_courier_presence_account').on(self.accountId),
    index('idx_courier_presence_status').on(self.status, self.locationAtMs),
    check('chk_courier_presence_status', sql`${self.status} IN ('online', 'resting', 'offline')`),
    check('chk_courier_presence_transport', sql`${self.transport} IN ('foot', 'bike', 'car')`),
    check(
      'chk_courier_presence_point',
      sql`(${self.lat} IS NULL) = (${self.lon} IS NULL) AND (${self.lat} IS NULL OR (${self.lat} BETWEEN -90 AND 90 AND ${self.lon} BETWEEN -180 AND 180))`,
    ),
  ],
);

/** The search for a courier for one order: which stage it is at and how it ended. */
export const deliveryDispatches = cloudSchemaRegistry.defineTable(
  { name: 'delivery_dispatches', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    orderId: pgUuidV7('order_id').notNull(),
    orderOrganizationId: pgUuidV7('order_organization_id').notNull(),
    state: text('state').notNull().default('searching'),
    /** The stages as they stood when the search began; a later change of settings does not shift it. */
    planJson: text('plan_json').notNull(),
    stageIndex: integer('stage_index').notNull().default(0),
    /** JSON array of courier account ids chosen for the current stage; null before it starts. */
    stageQueueJson: text('stage_queue_json'),
    stageCursor: integer('stage_cursor').notNull().default(0),
    startedAtMs: pgBigint('started_at_ms').notNull(),
    /** When the engine has to look at this search again. */
    nextCheckAtMs: pgBigint('next_check_at_ms').notNull(),
    assignedCourierAccountId: pgUuidV7('assigned_courier_account_id'),
    endedAtMs: pgBigint('ended_at_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_delivery_dispatches_order').on(self.orderId),
    index('idx_delivery_dispatches_due').on(self.state, self.nextCheckAtMs),
    index('idx_delivery_dispatches_courier').on(self.assignedCourierAccountId, self.state),
    check(
      'chk_delivery_dispatches_state',
      sql`${self.state} IN ('searching', 'assigned', 'exhausted', 'finished', 'cancelled')`,
    ),
  ],
);

/** One offer of one order to one courier. */
export const deliveryOffers = cloudSchemaRegistry.defineTable(
  { name: 'delivery_offers', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    dispatchId: pgUuidV7('dispatch_id').notNull(),
    orderId: pgUuidV7('order_id').notNull(),
    courierAccountId: pgUuidV7('courier_account_id').notNull(),
    stageIndex: integer('stage_index').notNull(),
    status: text('status').notNull().default('sent'),
    sentAtMs: pgBigint('sent_at_ms').notNull(),
    expiresAtMs: pgBigint('expires_at_ms').notNull(),
    respondedAtMs: pgBigint('responded_at_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_delivery_offers_once').on(
      self.dispatchId,
      self.courierAccountId,
      self.stageIndex,
    ),
    index('idx_delivery_offers_courier').on(self.courierAccountId, self.status, self.expiresAtMs),
    check(
      'chk_delivery_offers_status',
      sql`${self.status} IN ('sent', 'accepted', 'declined', 'expired', 'superseded')`,
    ),
  ],
);
