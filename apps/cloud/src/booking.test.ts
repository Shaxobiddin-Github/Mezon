import {
  CloudAuthStore,
  CloudTenantStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
  tashkentDate,
  tashkentDayStartMs,
  withPgTenantContext,
} from '@mezon/db-cloud';
import { unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import * as argon2 from '@node-rs/argon2';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from './config.js';
import { CloudJwtService } from './jwt.js';
import { buildCloudServer } from './server.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describePg('@mezon/cloud - stage 7 services and booking', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  const idGen = new DeterministicUuidV7Generator();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const ownerA = idGen.nextId();
  const managerA = idGen.nextId();
  let clockMs = 1_795_000_000_000n;
  const nowMs = unixMsFromBigInt(1_795_000_000_000n);
  const password = 'Kabinet2026!';

  const token = async (login: string) => {
    const res = await server.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { login, password },
    });
    expect(res.statusCode, res.payload).toBe(200);
    return (JSON.parse(res.payload) as { accessToken: string }).accessToken;
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-cabinet-app-password-123456789';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    const hash = await argon2.hash(password);
    const tenants = new CloudTenantStore(adminConn.pool);
    for (const [org, owner, login] of [
      [orgA, ownerA, 'kab_a'],
      [orgB, idGen.nextId(), 'kab_b'],
    ] as const) {
      await tenants.createOrganizationWithStoreAndOwner({
        organizationId: org,
        storeId: idGen.nextId(),
        ownerUserId: owner,
        loginIdentityId: idGen.nextId(),
        organizationName: `Org ${login}`,
        storeName: 'Bosh',
        storeCode: 'main',
        ownerUsername: login,
        ownerLogin: `${login}@guzar.uz`,
        passwordHash: hash,
        nowMs,
      });
    }
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      await c.query(
        `INSERT INTO cloud_users (id, organization_id, username, role, status, failed_login_attempts, created_at_ms, updated_at_ms)
         VALUES ($1, $2, 'kab_mgr', 'manager', 'active', 0, $3, $3)`,
        [managerA, orgA, String(nowMs)],
      );
      await c.query(
        `INSERT INTO cloud_login_identities (id, login, org_id, user_id, password_hash, created_at_ms, updated_at_ms)
         VALUES ($1, 'kab_mgr@guzar.uz', $2, $3, $4, $5, $5)`,
        [idGen.nextId(), orgA, managerA, hash, String(nowMs)],
      );
    });
    const secret = 'cabinet-test-jwt-secret-at-least-32-chars';
    server = await buildCloudServer({
      config: loadCloudConfig({
        NODE_ENV: 'test',
        PORT: '3000',
        HOST: '127.0.0.1',
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: secret,
        CORS_ORIGINS: 'http://localhost:5173',
      }),
      conn: appConn,
      jwtService: new CloudJwtService(secret),
      authStore: new CloudAuthStore(appConn.pool),
      clock: { nowMs: () => unixMsFromBigInt(clockMs) },
      idGen,
    });
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  const auth = async (login: string) => ({ authorization: `Bearer ${await token(login)}` });
  const call = async (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    payload?: unknown,
    headers?: Record<string, string>,
  ) =>
    server.inject({
      method,
      url,
      ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
      ...(headers ? { headers } : {}),
    });

  const H = (hh: number, mm = 0) => (hh * 60 + mm) * 60_000;
  let tomorrow = '';
  let day0 = 0;
  let serviceId = '';
  let ali = '';
  let vali = '';
  const slug = 'sartarosh';

  const slotsOf = async (date: string, resourceId?: string) => {
    const q = `serviceId=${serviceId}&date=${date}${resourceId ? `&resourceId=${resourceId}` : ''}`;
    const res = await call('GET', `/api/v1/public/shops/${slug}/booking/slots?${q}`);
    expect(res.statusCode, res.payload).toBe(200);
    return (JSON.parse(res.payload) as { slots: { startMs: string; resourceIds: string[] }[] })
      .slots;
  };
  const book = (startMs: number, extra: Record<string, unknown> = {}) =>
    call('POST', `/api/v1/public/shops/${slug}/bookings`, {
      serviceId,
      startMs: String(startMs),
      customerName: 'Aziz',
      customerPhone: '+998 90 111 22 33',
      ...extra,
    });

  it('a shop without services shows no booking; staff set up masters and services', async () => {
    const h = await auth('kab_a@guzar.uz');
    const week = Array.from({ length: 7 }, () => [[540, 1080]]);
    // Bookings live on the public page's link: without it the cabinet says so.
    const early = await call(
      'PUT',
      '/api/v1/admin/booking/resources',
      { name: 'Ali', kind: 'staff', capacity: 1, weeklyHours: week, daysOff: [], isActive: true },
      h,
    );
    expect(early.statusCode).toBe(409);
    expect(
      (await call('PUT', '/api/v1/admin/shop', { slug, title: 'Sartarosh', isEnabled: true }, h))
        .statusCode,
    ).toBe(200);
    let pub = JSON.parse((await call('GET', `/api/v1/public/shops/${slug}`)).payload) as {
      shop: { bookingEnabled?: boolean };
    };
    expect(pub.shop.bookingEnabled).toBe(false);
    expect((await call('GET', `/api/v1/public/shops/${slug}/booking`)).statusCode).toBe(200);

    const overlapping = await call(
      'PUT',
      '/api/v1/admin/booking/resources',
      {
        name: 'X',
        kind: 'staff',
        capacity: 1,
        weeklyHours: [
          [
            [540, 700],
            [600, 800],
          ],
          [],
          [],
          [],
          [],
          [],
          [],
        ],
        daysOff: [],
        isActive: true,
      },
      h,
    );
    expect(overlapping.statusCode).toBe(400);

    const saveRes = async (name: string) => {
      const r = await call(
        'PUT',
        '/api/v1/admin/booking/resources',
        { name, kind: 'staff', capacity: 1, weeklyHours: week, daysOff: [], isActive: true },
        h,
      );
      expect(r.statusCode, r.payload).toBe(200);
      return (JSON.parse(r.payload) as { resource: { id: string } }).resource.id;
    };
    ali = await saveRes('Ali');
    vali = await saveRes('Vali');
    const svc = await call(
      'PUT',
      '/api/v1/admin/booking/services',
      {
        name: 'Soch olish',
        durationMin: 30,
        bufferMin: 10,
        price: '5000000',
        resourceIds: [],
        isActive: true,
      },
      h,
    );
    expect(svc.statusCode, svc.payload).toBe(200);
    serviceId = (JSON.parse(svc.payload) as { service: { id: string } }).service.id;

    pub = JSON.parse((await call('GET', `/api/v1/public/shops/${slug}`)).payload) as typeof pub;
    expect(pub.shop.bookingEnabled).toBe(true);
    const info = JSON.parse(
      (await call('GET', `/api/v1/public/shops/${slug}/booking`)).payload,
    ) as {
      services: { id: string; resourceIds: string[] }[];
      resources: { id: string }[];
      today: string;
      chooseResource: boolean;
    };
    expect(info.services).toEqual([
      expect.objectContaining({ id: serviceId, resourceIds: [ali, vali] }),
    ]);
    expect(info.chooseResource).toBe(true);
    expect(info.today).toBe(tashkentDate(Number(clockMs)));
    day0 = (tashkentDayStartMs(info.today) ?? 0) + 86_400_000;
    tomorrow = tashkentDate(day0);
  });

  it('free times follow hours, buffer and who is taken; the last place cannot be taken twice', async () => {
    let slots = await slotsOf(tomorrow);
    expect(slots[0]).toEqual({ startMs: String(day0 + H(9)), resourceIds: [ali, vali] });
    // 30 min + 10 min buffer must end by 18:00: the last start is 17:15 (15-minute step).
    expect(slots.at(-1)?.startMs).toBe(String(day0 + H(17, 15)));

    const first = await book(day0 + H(9), { resourceId: ali });
    expect(first.statusCode, first.payload).toBe(201);
    const made = JSON.parse(first.payload) as {
      booking: { id: string; status: string; resourceName: string; price: string };
      path: string;
    };
    expect(made.booking).toMatchObject({
      status: 'confirmed',
      resourceName: 'Ali',
      price: '5000000',
    });
    expect(made.path).toMatch(new RegExp(`^/bron/${slug}/${made.booking.id}\\?t=.{20,}$`));

    expect((await book(day0 + H(9), { resourceId: ali })).statusCode).toBe(409);
    const anyone = JSON.parse((await book(day0 + H(9))).payload) as {
      booking: { resourceName: string };
    };
    expect(anyone.booking.resourceName).toBe('Vali');
    const full = await book(day0 + H(9));
    expect(full.statusCode).toBe(409);
    expect(JSON.parse(full.payload)).toMatchObject({ code: 'SLOT_TAKEN' });
    expect((await book(day0 + H(19))).statusCode).toBe(400); // after hours

    slots = await slotsOf(tomorrow);
    const starts = slots.map((s) => Number(s.startMs) - day0);
    expect(starts).not.toContain(H(9));
    expect(starts).not.toContain(H(9, 30)); // busy until 9:40 (buffer)
    expect(starts).toContain(H(9, 45));
    expect((await slotsOf(tomorrow, ali)).every((s) => s.resourceIds.join() === ali)).toBe(true);
  });

  it('the customer sees and cancels with the link only, and not too late', async () => {
    const res = await book(day0 + H(12), { resourceId: ali });
    const made = JSON.parse(res.payload) as { booking: { id: string }; path: string };
    const t = made.path.split('?t=')[1] ?? '';
    const url = `/api/v1/public/shops/${slug}/bookings/${made.booking.id}`;
    expect((await call('GET', `${url}?t=${'x'.repeat(24)}`)).statusCode).toBe(404);
    const seen = JSON.parse((await call('GET', `${url}?t=${t}`)).payload) as {
      canCancel: boolean;
    };
    expect(seen.canCancel).toBe(true);
    const cancelled = await call('POST', `${url}/cancel?t=${t}`);
    expect(cancelled.statusCode, cancelled.payload).toBe(200);
    expect(JSON.parse(cancelled.payload)).toMatchObject({
      booking: { status: 'cancelled' },
      canCancel: false,
    });
    expect((await slotsOf(tomorrow, ali)).map((s) => Number(s.startMs) - day0)).toContain(H(12));

    const late = JSON.parse((await book(day0 + H(15), { resourceId: ali })).payload) as {
      booking: { id: string };
      path: string;
    };
    const saved = clockMs;
    clockMs = BigInt(day0 + H(14)); // one hour before; the default cut-off is two hours
    const lt = late.path.split('?t=')[1] ?? '';
    const tooLate = await call(
      'POST',
      `/api/v1/public/shops/${slug}/bookings/${late.booking.id}/cancel?t=${lt}`,
    );
    expect(tooLate.statusCode).toBe(409);
    expect(JSON.parse(tooLate.payload)).toMatchObject({ code: 'BOOKING_CANCEL_TOO_LATE' });
    // Online booking keeps the lead time (60 min by default).
    expect((await book(day0 + H(14, 30), { resourceId: vali })).statusCode).toBe(400);
    clockMs = saved;
  });

  it('staff see the day, move bookings on, enter a phone booking, follow the settings', async () => {
    const h = await auth('kab_a@guzar.uz');
    const list = await call(
      'GET',
      `/api/v1/admin/bookings?from=${day0}&to=${day0 + 86_400_000}`,
      undefined,
      h,
    );
    const bookings = (JSON.parse(list.payload) as { bookings: { id: string; status: string }[] })
      .bookings;
    expect(bookings.length).toBe(4);
    const id = bookings[0]?.id ?? '';
    const done = await call('POST', `/api/v1/admin/bookings/${id}/status`, { status: 'done' }, h);
    expect(JSON.parse(done.payload)).toMatchObject({ booking: { status: 'done' } });
    expect(
      (await call('POST', `/api/v1/admin/bookings/${id}/status`, { status: 'new' }, h)).statusCode,
    ).toBe(409);

    const phone = {
      serviceId,
      resourceId: ali,
      startMs: String(day0 + H(20)),
      customerName: 'Bobur',
      customerPhone: '+998901234567',
    };
    expect((await call('POST', '/api/v1/admin/bookings', phone, h)).statusCode).toBe(400);
    const forced = await call('POST', '/api/v1/admin/bookings', { ...phone, force: true }, h);
    expect(forced.statusCode, forced.payload).toBe(201);
    expect(JSON.parse(forced.payload)).toMatchObject({ booking: { channel: 'cabinet' } });

    // Another organization sees none of it.
    const other = await call(
      'GET',
      `/api/v1/admin/bookings?from=${day0}&to=${day0 + 86_400_000}`,
      undefined,
      await auth('kab_b@guzar.uz'),
    );
    expect(JSON.parse(other.payload)).toEqual({ bookings: [] });

    const set = async (key: string, value: unknown) => {
      const r = await call('PUT', `/api/v1/admin/settings/${key}`, { value }, h);
      expect(r.statusCode, r.payload).toBe(200);
    };
    await set('booking.auto_confirm', false);
    await set('booking.customer_chooses_resource', false);
    const pending = JSON.parse((await book(day0 + H(16), { resourceId: vali })).payload) as {
      booking: { status: string };
    };
    expect(pending.booking.status).toBe('new');
    expect((await slotsOf(tomorrow))[0]?.resourceIds).toEqual([]);
    await set('booking.online_enabled', false);
    expect((await call('GET', `/api/v1/public/shops/${slug}/booking`)).statusCode).toBe(404);
    const pub = JSON.parse((await call('GET', `/api/v1/public/shops/${slug}`)).payload) as {
      shop: { bookingEnabled: boolean };
    };
    expect(pub.shop.bookingEnabled).toBe(false);
  });
});
