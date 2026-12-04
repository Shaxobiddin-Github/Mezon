import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Stage 7: services and booking (barber, clinic, car wash, tutor, a table or a room). Cloud-only
 * (`LOCAL`) tables, organization-scoped under RLS; the public page reaches them through the shop
 * slug like the online shop.
 *
 * - `cloud_booking_resources`: who or what is booked: a master, a doctor, a box, a table. Its
 *   week (`weekly_hours`: 7 lists of [from, to] minutes, Monday first) and days off are its own;
 *   `capacity` bookings may overlap on it (1 for a person, more for a group class).
 * - `cloud_booking_services`: what is booked: a haircut of 30 minutes for 50 000 so'm. The
 *   buffer is kept free after it (cleaning, notes). Empty `resource_ids` = any resource.
 * - `cloud_bookings`: one booking. Name and price are fixed when it is made.
 */
export const cloudBookingResources = cloudSchemaRegistry.defineTable(
  { name: 'cloud_booking_resources', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    storeId: text('store_id').notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('staff'),
    capacity: integer('capacity').notNull().default(1),
    weeklyHours: jsonb('weekly_hours')
      .notNull()
      .default(sql`'[[],[],[],[],[],[],[]]'::jsonb`),
    daysOff: jsonb('days_off')
      .notNull()
      .default(sql`'[]'::jsonb`),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
  }),
  (self) => [
    index('idx_cloud_booking_resources_store').on(self.organizationId, self.storeId),
    check('chk_cloud_booking_resources_kind', sql`${self.kind} IN ('staff', 'place')`),
    check('chk_cloud_booking_resources_capacity', sql`${self.capacity} BETWEEN 1 AND 500`),
    check('chk_cloud_booking_resources_name', sql`length(trim(${self.name})) BETWEEN 1 AND 80`),
  ],
);

export const cloudBookingServices = cloudSchemaRegistry.defineTable(
  { name: 'cloud_booking_services', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    name: text('name').notNull(),
    about: text('about'),
    durationMin: integer('duration_min').notNull(),
    bufferMin: integer('buffer_min').notNull().default(0),
    priceTiyin: pgBigint('price_tiyin')
      .notNull()
      .default(sql`0`),
    resourceIds: jsonb('resource_ids')
      .notNull()
      .default(sql`'[]'::jsonb`),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
  }),
  (self) => [
    check('chk_cloud_booking_services_duration', sql`${self.durationMin} BETWEEN 5 AND 1440`),
    check('chk_cloud_booking_services_buffer', sql`${self.bufferMin} BETWEEN 0 AND 600`),
    check('chk_cloud_booking_services_price', sql`${self.priceTiyin} >= 0`),
    check('chk_cloud_booking_services_name', sql`length(trim(${self.name})) BETWEEN 1 AND 80`),
  ],
);

export const cloudBookings = cloudSchemaRegistry.defineTable(
  { name: 'cloud_bookings', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    storeId: text('store_id').notNull(),
    bookingNo: integer('booking_no').notNull(),
    serviceId: text('service_id').notNull(),
    resourceId: text('resource_id').notNull(),
    serviceName: text('service_name').notNull(),
    resourceName: text('resource_name').notNull(),
    startsAtMs: pgBigint('starts_at_ms').notNull(),
    endsAtMs: pgBigint('ends_at_ms').notNull(),
    /** End plus the service's buffer: the resource is busy until then. */
    busyUntilMs: pgBigint('busy_until_ms').notNull(),
    customerName: text('customer_name').notNull(),
    customerPhone: text('customer_phone').notNull(),
    note: text('note'),
    status: text('status').notNull(),
    priceTiyin: pgBigint('price_tiyin').notNull(),
    channel: text('channel').notNull().default('online'),
    /** SHA-256 of the token the customer keeps to see or cancel the booking. */
    accessTokenHash: text('access_token_hash').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_cloud_bookings_no').on(self.organizationId, self.bookingNo),
    index('idx_cloud_bookings_resource').on(self.organizationId, self.resourceId, self.startsAtMs),
    index('idx_cloud_bookings_starts').on(self.organizationId, self.startsAtMs),
    check(
      'chk_cloud_bookings_status',
      sql`${self.status} IN ('new', 'confirmed', 'done', 'no_show', 'cancelled')`,
    ),
    check('chk_cloud_bookings_channel', sql`${self.channel} IN ('online', 'cabinet')`),
    check(
      'chk_cloud_bookings_times',
      sql`${self.endsAtMs} > ${self.startsAtMs} AND ${self.busyUntilMs} >= ${self.endsAtMs}`,
    ),
    check('chk_cloud_bookings_price', sql`${self.priceTiyin} >= 0`),
    check('chk_cloud_bookings_phone', sql`${self.customerPhone} ~ '^\\+?[0-9]{9,15}$'`),
  ],
);
