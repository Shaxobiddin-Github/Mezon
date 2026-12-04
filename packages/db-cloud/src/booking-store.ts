import { DomainError, type UnixMs, type UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import {
  type BusySpan,
  type SlotResource,
  type WeeklyHours,
  overlapCount,
  withinHours,
} from './booking-slots.js';
import { withPgTenantContext } from './connection.js';

export type BookingStatus = 'new' | 'confirmed' | 'done' | 'no_show' | 'cancelled';
export type BookingResourceKind = 'staff' | 'place';

export interface BookingResourceRow extends SlotResource {
  readonly storeId: string;
  readonly name: string;
  readonly kind: BookingResourceKind;
  readonly isActive: boolean;
  readonly sortOrder: number;
}

export interface BookingServiceRow {
  readonly id: string;
  readonly name: string;
  readonly about: string | null;
  readonly durationMin: number;
  readonly bufferMin: number;
  readonly priceTiyin: bigint;
  /** Empty = any active resource. */
  readonly resourceIds: readonly string[];
  readonly isActive: boolean;
  readonly sortOrder: number;
}

export interface BookingRow {
  readonly id: string;
  readonly bookingNo: number;
  readonly storeId: string;
  readonly serviceId: string;
  readonly resourceId: string;
  readonly serviceName: string;
  readonly resourceName: string;
  readonly startsAtMs: bigint;
  readonly endsAtMs: bigint;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly note: string | null;
  readonly status: BookingStatus;
  readonly priceTiyin: bigint;
  readonly channel: 'online' | 'cabinet';
  readonly createdAtMs: bigint;
  readonly updatedAtMs: bigint;
}

/** Status moves staff may make. */
export const BOOKING_TRANSITIONS: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = {
  new: ['confirmed', 'cancelled'],
  confirmed: ['done', 'no_show', 'cancelled'],
  done: [],
  no_show: [],
  cancelled: [],
};

/** Statuses that keep the resource busy. */
const BUSY_STATUSES = ['new', 'confirmed', 'done'];

const BOOKING_COLUMNS = `id, booking_no, store_id, service_id, resource_id, service_name, resource_name,
  starts_at_ms, ends_at_ms, customer_name, customer_phone, note, status, price_tiyin, channel,
  created_at_ms, updated_at_ms`;

interface BookingDbRow {
  id: string;
  booking_no: number;
  store_id: string;
  service_id: string;
  resource_id: string;
  service_name: string;
  resource_name: string;
  starts_at_ms: string;
  ends_at_ms: string;
  customer_name: string;
  customer_phone: string;
  note: string | null;
  status: BookingStatus;
  price_tiyin: string;
  channel: 'online' | 'cabinet';
  created_at_ms: string;
  updated_at_ms: string;
}

const toBooking = (r: BookingDbRow): BookingRow => ({
  id: r.id,
  bookingNo: r.booking_no,
  storeId: r.store_id,
  serviceId: r.service_id,
  resourceId: r.resource_id,
  serviceName: r.service_name,
  resourceName: r.resource_name,
  startsAtMs: BigInt(r.starts_at_ms),
  endsAtMs: BigInt(r.ends_at_ms),
  customerName: r.customer_name,
  customerPhone: r.customer_phone,
  note: r.note,
  status: r.status,
  priceTiyin: BigInt(r.price_tiyin),
  channel: r.channel,
  createdAtMs: BigInt(r.created_at_ms),
  updatedAtMs: BigInt(r.updated_at_ms),
});

/**
 * Stage 7 booking storage. Every call runs under the tenant (RLS). Making a booking takes an
 * organization-wide transaction lock, so two customers can never take the same last place.
 */
export class CloudBookingStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async listResources(organizationId: UuidV7, activeOnly: boolean): Promise<BookingResourceRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readResources(client, organizationId, activeOnly),
    );
  }

  async listServices(organizationId: UuidV7, activeOnly: boolean): Promise<BookingServiceRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readServices(client, organizationId, activeOnly),
    );
  }

  /** Creates (id null) or updates a resource; null when the id is not this organization's. */
  async saveResource(p: {
    readonly organizationId: UuidV7;
    readonly id: string | null;
    readonly storeId: string;
    readonly name: string;
    readonly kind: BookingResourceKind;
    readonly capacity: number;
    readonly weeklyHours: WeeklyHours;
    readonly daysOff: readonly string[];
    readonly isActive: boolean;
    readonly sortOrder: number;
    readonly nowMs: UnixMs;
  }): Promise<BookingResourceRow | null> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const values = [
        p.name,
        p.kind,
        p.capacity,
        JSON.stringify(p.weeklyHours),
        JSON.stringify(p.daysOff),
        p.isActive,
        p.sortOrder,
        p.nowMs,
      ];
      let id = p.id;
      if (id === null) {
        id = this.nextId();
        await client.query(
          `INSERT INTO cloud_booking_resources (id, organization_id, created_at_ms, updated_at_ms,
                  store_id, name, kind, capacity, weekly_hours, days_off, is_active, sort_order)
           VALUES ($9, $10, $8, $8, $11, $1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
          [...values, id, p.organizationId, p.storeId],
        );
      } else {
        const res = await client.query(
          `UPDATE cloud_booking_resources SET name = $1, kind = $2, capacity = $3,
                  weekly_hours = $4::jsonb, days_off = $5::jsonb, is_active = $6, sort_order = $7,
                  updated_at_ms = $8
            WHERE organization_id = $10 AND id = $9`,
          [...values, id, p.organizationId],
        );
        if (res.rowCount === 0) return null;
      }
      const rows = await readResources(client, p.organizationId, false);
      return rows.find((r) => r.id === id) ?? null;
    });
  }

  /** Creates (id null) or updates a service; null when the id is not this organization's. */
  async saveService(p: {
    readonly organizationId: UuidV7;
    readonly id: string | null;
    readonly name: string;
    readonly about: string | null;
    readonly durationMin: number;
    readonly bufferMin: number;
    readonly priceTiyin: bigint;
    readonly resourceIds: readonly string[];
    readonly isActive: boolean;
    readonly sortOrder: number;
    readonly nowMs: UnixMs;
  }): Promise<BookingServiceRow | null> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const values = [
        p.name,
        p.about,
        p.durationMin,
        p.bufferMin,
        p.priceTiyin.toString(),
        JSON.stringify(p.resourceIds),
        p.isActive,
        p.sortOrder,
        p.nowMs,
      ];
      let id = p.id;
      if (id === null) {
        id = this.nextId();
        await client.query(
          `INSERT INTO cloud_booking_services (id, organization_id, created_at_ms, updated_at_ms,
                  name, about, duration_min, buffer_min, price_tiyin, resource_ids, is_active,
                  sort_order)
           VALUES ($10, $11, $9, $9, $1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
          [...values, id, p.organizationId],
        );
      } else {
        const res = await client.query(
          `UPDATE cloud_booking_services SET name = $1, about = $2, duration_min = $3,
                  buffer_min = $4, price_tiyin = $5, resource_ids = $6::jsonb, is_active = $7,
                  sort_order = $8, updated_at_ms = $9
            WHERE organization_id = $11 AND id = $10`,
          [...values, id, p.organizationId],
        );
        if (res.rowCount === 0) return null;
      }
      const rows = await readServices(client, p.organizationId, false);
      return rows.find((r) => r.id === id) ?? null;
    });
  }

  /** Busy spans of the given resources overlapping [fromMs, toMs). */
  async busy(
    organizationId: UuidV7,
    resourceIds: readonly string[],
    fromMs: number,
    toMs: number,
  ): Promise<Map<string, BusySpan[]>> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readBusy(client, organizationId, resourceIds, fromMs, toMs),
    );
  }

  /**
   * Makes a booking on the given resource, or on the first of the service's resources that is
   * free (`resourceId` null). `force` (staff only) skips the working hours and capacity checks.
   */
  async createBooking(p: {
    readonly organizationId: UuidV7;
    readonly storeId: string;
    readonly serviceId: string;
    readonly resourceId: string | null;
    readonly startMs: number;
    readonly customerName: string;
    readonly customerPhone: string;
    readonly note: string | null;
    readonly status: 'new' | 'confirmed';
    readonly channel: 'online' | 'cabinet';
    readonly accessTokenHash: string;
    readonly force: boolean;
    readonly nowMs: UnixMs;
  }): Promise<BookingRow> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1 || ':booking'))", [
        p.organizationId,
      ]);
      const services = await readServices(client, p.organizationId, false);
      const service = services.find((s) => s.id === p.serviceId && s.isActive);
      if (service === undefined) {
        throw new DomainError('SERVICE_NOT_FOUND', 'No such service');
      }
      const resources = (await readResources(client, p.organizationId, true)).filter(
        (r) =>
          r.storeId === p.storeId &&
          (service.resourceIds.length === 0 || service.resourceIds.includes(r.id)) &&
          (p.resourceId === null || r.id === p.resourceId),
      );
      if (resources.length === 0) {
        throw new DomainError('SLOT_INVALID', 'Nobody does this service here');
      }
      const endMs = p.startMs + service.durationMin * 60_000;
      const busyUntil = endMs + service.bufferMin * 60_000;
      const busy = await readBusy(
        client,
        p.organizationId,
        resources.map((r) => r.id),
        p.startMs,
        busyUntil,
      );
      const chosen = resources.find(
        (r) =>
          p.force ||
          (withinHours(r, p.startMs, busyUntil) &&
            overlapCount(busy.get(r.id) ?? [], p.startMs, busyUntil) < r.capacity),
      );
      if (chosen === undefined) {
        const anyHours = resources.some((r) => withinHours(r, p.startMs, busyUntil));
        throw anyHours
          ? new DomainError('SLOT_TAKEN', 'This time was just taken')
          : new DomainError('SLOT_INVALID', 'This time is outside working hours');
      }
      const no = await client.query<{ n: number }>(
        'SELECT COALESCE(MAX(booking_no), 0) + 1 AS n FROM cloud_bookings WHERE organization_id = $1',
        [p.organizationId],
      );
      const id = this.nextId();
      await client.query(
        `INSERT INTO cloud_bookings (id, organization_id, created_at_ms, updated_at_ms, store_id,
                booking_no, service_id, resource_id, service_name, resource_name, starts_at_ms,
                ends_at_ms, busy_until_ms, customer_name, customer_phone, note, status,
                price_tiyin, channel, access_token_hash)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
                 $18, $19)`,
        [
          id,
          p.organizationId,
          p.nowMs,
          p.storeId,
          no.rows[0]?.n ?? 1,
          service.id,
          chosen.id,
          service.name,
          chosen.name,
          p.startMs,
          endMs,
          busyUntil,
          p.customerName,
          p.customerPhone,
          p.note,
          p.status,
          service.priceTiyin.toString(),
          p.channel,
          p.accessTokenHash,
        ],
      );
      const row = await readBooking(client, p.organizationId, id);
      if (row === null) throw new Error('booking vanished');
      return row;
    });
  }

  async getForCustomer(
    organizationId: UuidV7,
    id: UuidV7,
    accessTokenHash: string,
  ): Promise<BookingRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const ok = await client.query(
        'SELECT 1 FROM cloud_bookings WHERE organization_id = $1 AND id = $2 AND access_token_hash = $3',
        [organizationId, id, accessTokenHash],
      );
      return ok.rowCount === 0 ? null : readBooking(client, organizationId, id);
    });
  }

  /** Bookings starting in [fromMs, toMs), earliest first. */
  async listBookings(organizationId: UuidV7, fromMs: number, toMs: number): Promise<BookingRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<BookingDbRow>(
        `SELECT ${BOOKING_COLUMNS} FROM cloud_bookings
          WHERE organization_id = $1 AND starts_at_ms >= $2 AND starts_at_ms < $3
          ORDER BY starts_at_ms, booking_no LIMIT 2000`,
        [organizationId, fromMs, toMs],
      );
      return res.rows.map(toBooking);
    });
  }

  /**
   * Moves a booking on. With `customerToken` only cancelling is allowed, and only until
   * `cancelBeforeMs` before the start.
   */
  async setStatus(p: {
    readonly organizationId: UuidV7;
    readonly id: UuidV7;
    readonly to: BookingStatus;
    readonly customer?: { readonly accessTokenHash: string; readonly cancelBeforeMs: number };
    readonly nowMs: UnixMs;
  }): Promise<BookingRow> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const cur = await client.query<{ status: BookingStatus; starts_at_ms: string; h: string }>(
        `SELECT status, starts_at_ms, access_token_hash AS h FROM cloud_bookings
          WHERE organization_id = $1 AND id = $2 FOR UPDATE`,
        [p.organizationId, p.id],
      );
      const row = cur.rows[0];
      if (row === undefined || (p.customer && row.h !== p.customer.accessTokenHash)) {
        throw new DomainError('BOOKING_NOT_FOUND', 'No such booking');
      }
      if (!BOOKING_TRANSITIONS[row.status].includes(p.to) || (p.customer && p.to !== 'cancelled')) {
        throw new DomainError(
          'BOOKING_INVALID_TRANSITION',
          `Cannot move ${row.status} to ${p.to}`,
          {
            details: { from: row.status, to: p.to },
          },
        );
      }
      if (p.customer && Number(row.starts_at_ms) - Number(p.nowMs) < p.customer.cancelBeforeMs) {
        throw new DomainError(
          'BOOKING_CANCEL_TOO_LATE',
          'Too late to cancel online; call the shop',
        );
      }
      await client.query(
        'UPDATE cloud_bookings SET status = $3, updated_at_ms = $4 WHERE organization_id = $1 AND id = $2',
        [p.organizationId, p.id, p.to, p.nowMs],
      );
      const out = await readBooking(client, p.organizationId, p.id);
      if (out === null) throw new Error('booking vanished');
      return out;
    });
  }
}

async function readBooking(
  client: pg.PoolClient,
  organizationId: UuidV7,
  id: string,
): Promise<BookingRow | null> {
  const res = await client.query<BookingDbRow>(
    `SELECT ${BOOKING_COLUMNS} FROM cloud_bookings WHERE organization_id = $1 AND id = $2`,
    [organizationId, id],
  );
  const r = res.rows[0];
  return r ? toBooking(r) : null;
}

async function readBusy(
  client: pg.PoolClient,
  organizationId: UuidV7,
  resourceIds: readonly string[],
  fromMs: number,
  toMs: number,
): Promise<Map<string, BusySpan[]>> {
  const res = await client.query<{ resource_id: string; s: string; u: string }>(
    `SELECT resource_id, starts_at_ms AS s, busy_until_ms AS u FROM cloud_bookings
      WHERE organization_id = $1 AND resource_id = ANY($2::text[]) AND status = ANY($5::text[])
        AND starts_at_ms < $4 AND busy_until_ms > $3`,
    [organizationId, resourceIds, fromMs, toMs, BUSY_STATUSES],
  );
  const out = new Map<string, BusySpan[]>();
  for (const r of res.rows) {
    const list = out.get(r.resource_id) ?? [];
    list.push({ startMs: Number(r.s), busyUntilMs: Number(r.u) });
    out.set(r.resource_id, list);
  }
  return out;
}

async function readResources(
  client: pg.PoolClient,
  organizationId: UuidV7,
  activeOnly: boolean,
): Promise<BookingResourceRow[]> {
  const res = await client.query<{
    id: string;
    store_id: string;
    name: string;
    kind: BookingResourceKind;
    capacity: number;
    weekly_hours: [number, number][][];
    days_off: string[];
    is_active: boolean;
    sort_order: number;
  }>(
    `SELECT id, store_id, name, kind, capacity, weekly_hours, days_off, is_active, sort_order
       FROM cloud_booking_resources
      WHERE organization_id = $1 AND ($2::boolean = false OR is_active)
      ORDER BY sort_order, created_at_ms`,
    [organizationId, activeOnly],
  );
  return res.rows.map((r) => ({
    id: r.id,
    storeId: r.store_id,
    name: r.name,
    kind: r.kind,
    capacity: r.capacity,
    weeklyHours: r.weekly_hours,
    daysOff: r.days_off,
    isActive: r.is_active,
    sortOrder: r.sort_order,
  }));
}

async function readServices(
  client: pg.PoolClient,
  organizationId: UuidV7,
  activeOnly: boolean,
): Promise<BookingServiceRow[]> {
  const res = await client.query<{
    id: string;
    name: string;
    about: string | null;
    duration_min: number;
    buffer_min: number;
    price_tiyin: string;
    resource_ids: string[];
    is_active: boolean;
    sort_order: number;
  }>(
    `SELECT id, name, about, duration_min, buffer_min, price_tiyin, resource_ids, is_active,
            sort_order
       FROM cloud_booking_services
      WHERE organization_id = $1 AND ($2::boolean = false OR is_active)
      ORDER BY sort_order, created_at_ms`,
    [organizationId, activeOnly],
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    about: r.about,
    durationMin: r.duration_min,
    bufferMin: r.buffer_min,
    priceTiyin: BigInt(r.price_tiyin),
    resourceIds: r.resource_ids,
    isActive: r.is_active,
    sortOrder: r.sort_order,
  }));
}
