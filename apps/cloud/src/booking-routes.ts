import { createHash, randomBytes } from 'node:crypto';
import {
  type BookingDto,
  type BookingResourceDto,
  type BookingServiceDto,
  CreateCabinetBookingRequestSchema,
  CreatePublicBookingRequestSchema,
  type PublicBookingInfoDto,
  SaveBookingResourceRequestSchema,
  SaveBookingServiceRequestSchema,
  SetBookingStatusRequestSchema,
} from '@mezon/contracts';
import type {
  BookingResourceRow,
  BookingRow,
  BookingServiceRow,
  CloudBookingStore,
  CloudShopStore,
  CloudTelegramStore,
  ShopLookup,
} from '@mezon/db-cloud';
import { freeStarts, tashkentDate, tashkentDayStartMs } from '@mezon/db-cloud';
import { DomainError, type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { TelegramClient } from '@mezon/drivers';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { BOOKING_SETTINGS } from './booking-settings.js';
import type { SettingsService } from './settings/settings-service.js';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const DAY_MS = 86_400_000;

const ERROR_STATUS: Partial<Record<string, number>> = {
  SERVICE_NOT_FOUND: 404,
  SLOT_TAKEN: 409,
  SLOT_INVALID: 400,
  BOOKING_NOT_FOUND: 404,
  BOOKING_INVALID_TRANSITION: 409,
  BOOKING_CANCEL_TOO_LATE: 409,
};

export const toBookingDto = (b: BookingRow): BookingDto => ({
  id: b.id,
  bookingNo: b.bookingNo,
  serviceId: b.serviceId,
  resourceId: b.resourceId,
  serviceName: b.serviceName,
  resourceName: b.resourceName,
  startsAtMs: b.startsAtMs.toString(),
  endsAtMs: b.endsAtMs.toString(),
  customerName: b.customerName,
  customerPhone: b.customerPhone,
  note: b.note,
  status: b.status,
  price: b.priceTiyin.toString(),
  channel: b.channel,
  createdAtMs: b.createdAtMs.toString(),
});

const toResourceDto = (r: BookingResourceRow): BookingResourceDto => ({
  id: r.id,
  storeId: r.storeId,
  name: r.name,
  kind: r.kind,
  capacity: r.capacity,
  weeklyHours: r.weeklyHours.map((d) => d.map(([a, b]) => [a, b] as [number, number])),
  daysOff: [...r.daysOff],
  isActive: r.isActive,
  sortOrder: r.sortOrder,
});

const toServiceDto = (s: BookingServiceRow): BookingServiceDto => ({
  id: s.id,
  name: s.name,
  about: s.about,
  durationMin: s.durationMin,
  bufferMin: s.bufferMin,
  price: s.priceTiyin.toString(),
  resourceIds: [...s.resourceIds],
  isActive: s.isActive,
  sortOrder: s.sortOrder,
});

/** "12-dekabr, 14:30" in Tashkent time. */
export function formatBookingTime(ms: bigint | number): string {
  const d = new Date(Number(ms) + 5 * 3_600_000);
  const months = [
    'yanvar',
    'fevral',
    'mart',
    'aprel',
    'may',
    'iyun',
    'iyul',
    'avgust',
    'sentabr',
    'oktabr',
    'noyabr',
    'dekabr',
  ];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${String(d.getUTCDate())}-${months[d.getUTCMonth()] ?? ''}, ${hh}:${mm}`;
}

export function formatNewBookingMessage(shopTitle: string, b: BookingRow): string {
  return [
    `📅 Yangi bron #${String(b.bookingNo)} — ${shopTitle}`,
    `${b.serviceName} · ${b.resourceName}`,
    formatBookingTime(b.startsAtMs),
    `${b.customerName}, ${b.customerPhone}`,
    ...(b.note ? [`«${b.note}»`] : []),
    ...(b.status === 'new' ? ['Tasdiqlash kerak (kabinet → Bron)'] : []),
  ].join('\n');
}

/**
 * Stage 7, services and booking:
 * - GET  /api/v1/public/shops/:slug/booking                    services, masters, rules
 * - GET  /api/v1/public/shops/:slug/booking/slots?serviceId&date[&resourceId]
 * - POST /api/v1/public/shops/:slug/bookings                    a customer's booking
 * - GET  /api/v1/public/shops/:slug/bookings/:id?t=             its status (token only)
 * - POST /api/v1/public/shops/:slug/bookings/:id/cancel?t=      the customer cancels
 * - GET  /api/v1/admin/booking/setup, PUT .../services, PUT .../resources
 * - GET  /api/v1/admin/bookings?from&to, POST /api/v1/admin/bookings,
 *   POST /api/v1/admin/bookings/:id/status                      (owner / manager)
 */
export function registerBookingRoutes(
  app: FastifyInstance,
  o: {
    readonly store: CloudBookingStore;
    readonly shops: CloudShopStore;
    readonly telegramStore: CloudTelegramStore;
    readonly telegramClient: TelegramClient | null;
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly clock: { nowMs(): UnixMs };
    readonly settings?: SettingsService;
  },
): { readonly bookingAvailable: (shop: ShopLookup) => Promise<boolean> } {
  const rule = async <T>(
    def: { readonly defaultValue: T } & Parameters<SettingsService['get']>[0],
    shop: { organizationId: UuidV7; storeId: string },
  ): Promise<T> => {
    if (o.settings === undefined) return def.defaultValue;
    return (await o.settings.get(def, {
      organizationId: shop.organizationId,
      storeId: shop.storeId,
      regionId: null,
    })) as T;
  };

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof DomainError) {
      const status = ERROR_STATUS[err.code];
      if (status !== undefined) {
        return reply
          .code(status)
          .send({ error: err.code, code: err.code, message: err.message, details: err.details });
      }
    }
    throw err;
  };
  const bad = (reply: FastifyReply, message = 'Validation Error') =>
    reply.code(400).send({ error: 'VALIDATION_ERROR', code: 'VALIDATION_ERROR', message });
  const notFound = (reply: FastifyReply, code: string) =>
    reply.code(404).send({ error: 'NOT_FOUND', code });
  const uuid = (raw: string | undefined): UuidV7 | null => {
    try {
      return raw === undefined ? null : parseUuidV7(raw);
    } catch {
      return null;
    }
  };
  const publicLimit = { rateLimit: { max: 120, timeWindow: '1 minute' } };
  const bookLimit = { rateLimit: { max: 10, timeWindow: '10 minutes' } };

  /** The shop behind a slug when it takes bookings online, else null. */
  const bookingShop = async (slug: string): Promise<ShopLookup | null> => {
    const shop = await o.shops.lookupSlug(slug.toLowerCase());
    if (shop === null) return null;
    return (await rule(BOOKING_SETTINGS.onlineEnabled, shop)) ? shop : null;
  };

  /** Services on sale at this shop's branch and the active resources there. */
  const catalogue = async (shop: { organizationId: UuidV7; storeId: string }) => {
    const [services, resources] = await Promise.all([
      o.store.listServices(shop.organizationId, true),
      o.store.listResources(shop.organizationId, true),
    ]);
    const here = resources.filter((r) => r.storeId === shop.storeId);
    const ids = new Set(here.map((r) => r.id));
    const offered = services
      .map((s) => ({
        service: s,
        resources:
          s.resourceIds.length === 0 ? here : here.filter((r) => s.resourceIds.includes(r.id)),
      }))
      .filter((x) => x.resources.length > 0 && x.resources.every((r) => ids.has(r.id)));
    return { offered, resources: here };
  };

  /** Whether the shop page should show the booking link. */
  const bookingAvailable = async (shop: ShopLookup): Promise<boolean> => {
    if (!(await rule(BOOKING_SETTINGS.onlineEnabled, shop))) return false;
    return (await catalogue(shop)).offered.length > 0;
  };

  app.get<{ Params: { slug: string } }>(
    '/api/v1/public/shops/:slug/booking',
    { config: publicLimit },
    async (req, reply) => {
      const shop = await bookingShop(req.params.slug);
      if (shop === null) return notFound(reply, 'SHOP_NOT_FOUND');
      const settings = await o.shops.getShop(shop.organizationId);
      const { offered, resources } = await catalogue(shop);
      const [chooseResource, horizonDays] = await Promise.all([
        rule(BOOKING_SETTINGS.chooseResource, shop),
        rule(BOOKING_SETTINGS.horizonDays, shop),
      ]);
      const body: PublicBookingInfoDto = {
        shopTitle: settings?.title ?? '',
        shopPhone: settings?.phone ?? null,
        address: settings?.address ?? null,
        services: offered.map(({ service: s, resources: rs }) => ({
          id: s.id,
          name: s.name,
          about: s.about,
          durationMin: s.durationMin,
          price: s.priceTiyin.toString(),
          resourceIds: rs.map((r) => r.id),
        })),
        resources: chooseResource
          ? resources.map((r) => ({ id: r.id, name: r.name, kind: r.kind }))
          : [],
        chooseResource,
        horizonDays,
        today: tashkentDate(Number(o.clock.nowMs())),
      };
      return body;
    },
  );

  app.get<{
    Params: { slug: string };
    Querystring: { serviceId?: string; date?: string; resourceId?: string };
  }>('/api/v1/public/shops/:slug/booking/slots', { config: publicLimit }, async (req, reply) => {
    const shop = await bookingShop(req.params.slug);
    if (shop === null) return notFound(reply, 'SHOP_NOT_FOUND');
    const serviceId = uuid(req.query.serviceId);
    const date = req.query.date ?? '';
    const day = tashkentDayStartMs(date);
    if (serviceId === null || day === null) return bad(reply);
    const [chooseResource, stepMin, leadMin, horizonDays] = await Promise.all([
      rule(BOOKING_SETTINGS.chooseResource, shop),
      rule(BOOKING_SETTINGS.slotStepMin, shop),
      rule(BOOKING_SETTINGS.leadMin, shop),
      rule(BOOKING_SETTINGS.horizonDays, shop),
    ]);
    const now = Number(o.clock.nowMs());
    const today = tashkentDayStartMs(tashkentDate(now)) ?? now;
    if (day < today || day >= today + horizonDays * DAY_MS) return { date, slots: [] };
    const entry = (await catalogue(shop)).offered.find((x) => x.service.id === serviceId);
    if (entry === undefined) return notFound(reply, 'SERVICE_NOT_FOUND');
    const wanted = chooseResource && req.query.resourceId ? req.query.resourceId : null;
    const resources = entry.resources.filter((r) => wanted === null || r.id === wanted);
    const busy = await o.store.busy(
      shop.organizationId,
      resources.map((r) => r.id),
      day,
      day + 2 * DAY_MS,
    );
    const byStart = new Map<number, string[]>();
    for (const r of resources) {
      for (const start of freeStarts({
        resource: r,
        busy: busy.get(r.id) ?? [],
        date,
        durationMin: entry.service.durationMin,
        bufferMin: entry.service.bufferMin,
        stepMin,
        notBeforeMs: now + leadMin * 60_000,
      })) {
        byStart.set(start, [...(byStart.get(start) ?? []), r.id]);
      }
    }
    const slots = [...byStart.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([start, ids]) => ({
        startMs: String(start),
        resourceIds: chooseResource ? ids : [],
      }));
    return { date, slots };
  });

  app.post<{ Params: { slug: string } }>(
    '/api/v1/public/shops/:slug/bookings',
    { config: bookLimit },
    async (req, reply) => {
      const shop = await bookingShop(req.params.slug);
      if (shop === null) return notFound(reply, 'SHOP_NOT_FOUND');
      const parsed = CreatePublicBookingRequestSchema.safeParse(req.body);
      if (!parsed.success) return bad(reply);
      const d = parsed.data;
      const [chooseResource, leadMin, horizonDays, autoConfirm] = await Promise.all([
        rule(BOOKING_SETTINGS.chooseResource, shop),
        rule(BOOKING_SETTINGS.leadMin, shop),
        rule(BOOKING_SETTINGS.horizonDays, shop),
        rule(BOOKING_SETTINGS.autoConfirm, shop),
      ]);
      const now = Number(o.clock.nowMs());
      const start = Number(d.startMs);
      const today = tashkentDayStartMs(tashkentDate(now)) ?? now;
      if (start < now + leadMin * 60_000 || start >= today + horizonDays * DAY_MS) {
        return reply.code(400).send({
          error: 'SLOT_INVALID',
          code: 'SLOT_INVALID',
          message: 'This time cannot be booked online',
        });
      }
      const entry = (await catalogue(shop)).offered.find((x) => x.service.id === d.serviceId);
      if (entry === undefined) return notFound(reply, 'SERVICE_NOT_FOUND');
      const token = randomBytes(18).toString('base64url');
      try {
        const booking = await o.store.createBooking({
          organizationId: shop.organizationId,
          storeId: shop.storeId,
          serviceId: d.serviceId,
          resourceId: chooseResource ? (d.resourceId ?? null) : null,
          startMs: start,
          customerName: d.customerName,
          customerPhone: d.customerPhone,
          note: d.note && d.note.length > 0 ? d.note : null,
          status: autoConfirm ? 'confirmed' : 'new',
          channel: 'online',
          accessTokenHash: sha256(token),
          force: false,
          nowMs: o.clock.nowMs(),
        });
        void notifyStaff(shop.organizationId, booking).catch((err: unknown) =>
          req.log.warn({ err, event: 'booking.notify_failed' }, 'Booking notice'),
        );
        void reply.code(201);
        return {
          booking: toBookingDto(booking),
          path: `/bron/${req.params.slug.toLowerCase()}/${booking.id}?t=${token}`,
        };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  const customerView = async (shop: ShopLookup, b: BookingRow) => {
    const [settings, cancelBeforeMin] = await Promise.all([
      o.shops.getShop(shop.organizationId),
      rule(BOOKING_SETTINGS.cancelBeforeMin, shop),
    ]);
    const open = b.status === 'new' || b.status === 'confirmed';
    return {
      booking: toBookingDto(b),
      canCancel: open && Number(b.startsAtMs) - Number(o.clock.nowMs()) >= cancelBeforeMin * 60_000,
      shopTitle: settings?.title ?? '',
      shopPhone: settings?.phone ?? null,
    };
  };

  app.get<{ Params: { slug: string; id: string }; Querystring: { t?: string } }>(
    '/api/v1/public/shops/:slug/bookings/:id',
    { config: publicLimit },
    async (req, reply) => {
      const shop = await o.shops.lookupSlug(req.params.slug.toLowerCase());
      const id = uuid(req.params.id);
      const token = req.query.t ?? '';
      if (shop === null || id === null || token.length < 16) {
        return notFound(reply, 'BOOKING_NOT_FOUND');
      }
      const b = await o.store.getForCustomer(shop.organizationId, id, sha256(token));
      if (b === null) return notFound(reply, 'BOOKING_NOT_FOUND');
      return customerView(shop, b);
    },
  );

  app.post<{ Params: { slug: string; id: string }; Querystring: { t?: string } }>(
    '/api/v1/public/shops/:slug/bookings/:id/cancel',
    { config: bookLimit },
    async (req, reply) => {
      const shop = await o.shops.lookupSlug(req.params.slug.toLowerCase());
      const id = uuid(req.params.id);
      const token = req.query.t ?? '';
      if (shop === null || id === null || token.length < 16) {
        return notFound(reply, 'BOOKING_NOT_FOUND');
      }
      try {
        const cancelBeforeMin = await rule(BOOKING_SETTINGS.cancelBeforeMin, shop);
        const b = await o.store.setStatus({
          organizationId: shop.organizationId,
          id,
          to: 'cancelled',
          customer: { accessTokenHash: sha256(token), cancelBeforeMs: cancelBeforeMin * 60_000 },
          nowMs: o.clock.nowMs(),
        });
        void notifyText(
          shop.organizationId,
          `❌ Mijoz bronni bekor qildi #${String(b.bookingNo)}: ${b.serviceName}, ${formatBookingTime(b.startsAtMs)}`,
        ).catch(() => undefined);
        return await customerView(shop, b);
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  async function notifyText(orgId: UuidV7, text: string): Promise<void> {
    if (o.telegramClient === null) return;
    for (const target of await o.telegramStore.listStaffTargets(orgId)) {
      await o.telegramClient.sendMessage(target.chatId, text).catch(() => undefined);
    }
  }
  async function notifyStaff(orgId: UuidV7, b: BookingRow): Promise<void> {
    if (o.telegramClient === null) return;
    const settings = await o.shops.getShop(orgId);
    await notifyText(orgId, formatNewBookingMessage(settings?.title ?? '', b));
  }

  // ---- cabinet ----
  const pre = { preHandler: [o.requireAdminAuth] };
  const shopRequired = (reply: FastifyReply) =>
    reply.code(409).send({
      error: 'SHOP_REQUIRED',
      code: 'SHOP_REQUIRED',
      message: 'Set up the public page (Online shop) first: bookings live on its link',
    });

  app.get('/api/v1/admin/booking/setup', pre, async (req) => {
    const org = req.user!.org;
    const [services, resources] = await Promise.all([
      o.store.listServices(org, false),
      o.store.listResources(org, false),
    ]);
    return { services: services.map(toServiceDto), resources: resources.map(toResourceDto) };
  });

  app.put('/api/v1/admin/booking/resources', pre, async (req, reply) => {
    const parsed = SaveBookingResourceRequestSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, parsed.error.issues[0]?.message);
    const shop = await o.shops.getShop(req.user!.org);
    if (shop === null) return shopRequired(reply);
    const d = parsed.data;
    const saved = await o.store.saveResource({
      organizationId: req.user!.org,
      id: d.id ?? null,
      storeId: shop.storeId,
      name: d.name,
      kind: d.kind,
      capacity: d.capacity,
      weeklyHours: d.weeklyHours,
      daysOff: [...new Set(d.daysOff)].sort(),
      isActive: d.isActive,
      sortOrder: d.sortOrder,
      nowMs: o.clock.nowMs(),
    });
    if (saved === null) return notFound(reply, 'RESOURCE_NOT_FOUND');
    return { resource: toResourceDto(saved) };
  });

  app.put('/api/v1/admin/booking/services', pre, async (req, reply) => {
    const parsed = SaveBookingServiceRequestSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, parsed.error.issues[0]?.message);
    const d = parsed.data;
    const saved = await o.store.saveService({
      organizationId: req.user!.org,
      id: d.id ?? null,
      name: d.name,
      about: d.about && d.about.length > 0 ? d.about : null,
      durationMin: d.durationMin,
      bufferMin: d.bufferMin,
      priceTiyin: BigInt(d.price),
      resourceIds: [...new Set(d.resourceIds)],
      isActive: d.isActive,
      sortOrder: d.sortOrder,
      nowMs: o.clock.nowMs(),
    });
    if (saved === null) return notFound(reply, 'SERVICE_NOT_FOUND');
    return { service: toServiceDto(saved) };
  });

  app.get<{ Querystring: { from?: string; to?: string } }>(
    '/api/v1/admin/bookings',
    pre,
    async (req, reply) => {
      const from = Number(req.query.from ?? '');
      const to = Number(req.query.to ?? '');
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from) {
        return bad(reply);
      }
      if (to - from > 62 * DAY_MS) return bad(reply, 'At most 62 days at once');
      const rows = await o.store.listBookings(req.user!.org, from, to);
      return { bookings: rows.map(toBookingDto) };
    },
  );

  app.post('/api/v1/admin/bookings', pre, async (req, reply) => {
    const parsed = CreateCabinetBookingRequestSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply);
    const shop = await o.shops.getShop(req.user!.org);
    if (shop === null) return shopRequired(reply);
    const d = parsed.data;
    try {
      const booking = await o.store.createBooking({
        organizationId: req.user!.org,
        storeId: shop.storeId,
        serviceId: d.serviceId,
        resourceId: d.resourceId ?? null,
        startMs: Number(d.startMs),
        customerName: d.customerName,
        customerPhone: d.customerPhone,
        note: d.note && d.note.length > 0 ? d.note : null,
        status: 'confirmed',
        channel: 'cabinet',
        accessTokenHash: sha256(randomBytes(18).toString('base64url')),
        force: d.force === true,
        nowMs: o.clock.nowMs(),
      });
      void reply.code(201);
      return { booking: toBookingDto(booking) };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/bookings/:id/status',
    pre,
    async (req, reply) => {
      const id = uuid(req.params.id);
      const parsed = SetBookingStatusRequestSchema.safeParse(req.body);
      if (id === null || !parsed.success) return bad(reply);
      try {
        const b = await o.store.setStatus({
          organizationId: req.user!.org,
          id,
          to: parsed.data.status,
          nowMs: o.clock.nowMs(),
        });
        return { booking: toBookingDto(b) };
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  /** Lets the shop page know whether to show the booking link. */
  return { bookingAvailable };
}
