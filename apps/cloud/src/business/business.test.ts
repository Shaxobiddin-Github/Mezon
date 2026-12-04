import {
  CloudTenantStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
  withPgTenantContext,
} from '@mezon/db-cloud';
import { unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import * as argon2 from '@node-rs/argon2';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from '../config.js';
import { buildCloudServer } from '../server.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
type Json = Record<string, any>;

describePg('@mezon/cloud - business core: type, branch profile, working hours (phase 0)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  const idGen = new DeterministicUuidV7Generator();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const storeA = idGen.nextId();
  const storeB = idGen.nextId();
  const nowMs = unixMsFromBigInt(1_796_000_000_000n);
  const password = 'Kabinet2026!';
  const REGION = '01940000-0000-7000-8000-000000000003';
  const tokens: Record<string, string> = {};

  const call = async (
    method: 'GET' | 'PUT',
    path: string,
    who: string | null,
    payload?: unknown,
  ) => {
    const res = await server.inject({
      method,
      url: `/api/v1/business${path}`,
      headers: who ? { authorization: `Bearer ${tokens[who] ?? ''}` } : {},
      payload: payload as object | undefined,
    });
    return { status: res.statusCode, body: (res.payload ? JSON.parse(res.payload) : {}) as Json };
  };

  const branchBody = (over: Json = {}) => ({
    name: 'Guzar markazi',
    regionId: REGION,
    address: "Mustaqillik ko'chasi 12",
    landmark: "Eski bozor ro'parasi",
    location: { lat: 39.9, lon: 66.26 },
    phone: '+998901234567',
    description: { 'uz-Latn': 'Oziq-ovqat doʻkoni', ru: 'Продуктовый магазин' },
    isActive: true,
    temporarilyClosed: false,
    ...over,
  });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-business-app-password-12345678';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    const hash = await argon2.hash(password);
    const tenants = new CloudTenantStore(adminConn.pool);
    for (const [org, store, login] of [
      [orgA, storeA, 'biz_a'],
      [orgB, storeB, 'biz_b'],
    ] as const) {
      await tenants.createOrganizationWithStoreAndOwner({
        organizationId: org,
        storeId: store,
        ownerUserId: idGen.nextId(),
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
    const managerId = idGen.nextId();
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      await c.query(
        `INSERT INTO cloud_users (id, organization_id, username, role, status, failed_login_attempts, created_at_ms, updated_at_ms)
         VALUES ($1, $2, 'biz_mgr', 'manager', 'active', 0, $3, $3)`,
        [managerId, orgA, nowMs],
      );
      await c.query(
        `INSERT INTO cloud_login_identities (id, created_at_ms, updated_at_ms, login, org_id, user_id, password_hash)
         VALUES ($1, $5, $5, 'biz_mgr@guzar.uz', $2, $3, $4)`,
        [idGen.nextId(), orgA, managerId, hash, nowMs],
      );
    });
    server = await buildCloudServer({
      config: loadCloudConfig({
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: 'test-jwt-secret-that-is-long-enough-123456',
        NODE_ENV: 'test',
      }),
      conn: appConn,
      idGen,
    });
    for (const login of ['biz_a', 'biz_b', 'biz_mgr']) {
      const res = await server.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { login: `${login}@guzar.uz`, password },
      });
      expect(res.statusCode, res.payload).toBe(200);
      tokens[login] = (JSON.parse(res.payload) as { accessToken: string }).accessToken;
    }
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('needs a cabinet sign-in', async () => {
    expect((await call('GET', '/types', null)).status).toBe(401);
    expect((await call('GET', '/branches', null)).status).toBe(401);
  });

  it('lists the business type templates', async () => {
    const res = await call('GET', '/types', 'biz_a');
    expect(res.status).toBe(200);
    const keys = (res.body.businessTypes as Json[]).map((t) => t.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'shop',
        'restaurant',
        'pharmacy',
        'barbershop',
        'food_court',
        'wholesale',
      ]),
    );
    // Stage 10: the platform's order (sort_order) and the modules built since phase 0.
    expect(keys[0]).toBe('shop');
    const shop = (res.body.businessTypes as Json[]).find((t) => t.key === 'shop');
    expect(shop?.modules).toEqual([
      'goods_stock',
      'weight_goods',
      'delivery',
      'pickup',
      'own_couriers',
    ]);
    const barbershop = (res.body.businessTypes as Json[]).find((t) => t.key === 'barbershop');
    expect(barbershop?.settingsPreset).toEqual({ 'booking.online_enabled': true });
    expect((res.body.moduleCatalog as Json[]).length).toBeGreaterThan(10);
    expect(shop?.name['uz-Latn']).toBe("Do'kon");
  });

  it('lets the owner apply with a type and a subset of its modules', async () => {
    expect((await call('GET', '/profile', 'biz_a')).body.profile).toBeNull();

    const byManager = await call('PUT', '/profile', 'biz_mgr', {
      businessTypeKey: 'shop',
      modules: ['goods_stock'],
    });
    expect(byManager.status).toBe(403);

    const unknown = await call('PUT', '/profile', 'biz_a', {
      businessTypeKey: 'casino',
      modules: ['delivery'],
    });
    expect(unknown.status).toBe(400);

    const foreign = await call('PUT', '/profile', 'biz_a', {
      businessTypeKey: 'shop',
      modules: ['goods_stock', 'booking'],
    });
    expect(foreign.status).toBe(400);
    expect(foreign.body.details.modules).toEqual(['booking']);

    const saved = await call('PUT', '/profile', 'biz_a', {
      businessTypeKey: 'shop',
      modules: ['goods_stock', 'pickup'],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.profile).toMatchObject({
      organizationId: orgA,
      businessTypeKey: 'shop',
      status: 'application',
      modules: ['goods_stock', 'pickup'],
    });

    // Changing the modules keeps the status the platform set.
    await adminConn.pool.query(
      `UPDATE merchant_profiles SET status = 'approved' WHERE organization_id = $1`,
      [orgA],
    );
    const changed = await call('PUT', '/profile', 'biz_a', {
      businessTypeKey: 'shop',
      modules: ['goods_stock', 'pickup', 'delivery'],
    });
    expect(changed.body.profile.status).toBe('approved');
    expect((await call('GET', '/profile', 'biz_mgr')).body.profile.modules).toHaveLength(3);
    expect((await call('GET', '/profile', 'biz_b')).body.profile).toBeNull();
  });

  it('shows a store as an unlisted branch until its profile is saved', async () => {
    const res = await call('GET', '/branches', 'biz_a');
    expect(res.status).toBe(200);
    expect(res.body.branches).toHaveLength(1);
    expect(res.body.branches[0]).toMatchObject({
      id: storeA,
      name: 'Bosh',
      isActive: false,
      temporarilyClosed: false,
      location: null,
      hours: { weekly: [], special: [] },
    });
  });

  it('saves the branch profile without touching the store', async () => {
    const saved = await call('PUT', `/branches/${storeA}`, 'biz_mgr', branchBody());
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.branch).toMatchObject({
      id: storeA,
      regionId: REGION,
      name: 'Guzar markazi',
      landmark: "Eski bozor ro'parasi",
      location: { lat: 39.9, lon: 66.26 },
      isActive: true,
    });
    expect(saved.body.branch.description.ru).toBe('Продуктовый магазин');

    const store = await adminConn.pool.query<{ name: string }>(
      'SELECT name FROM cloud_stores WHERE id = $1',
      [storeA],
    );
    expect(store.rows[0]?.name).toBe('Bosh');

    const closed = await call(
      'PUT',
      `/branches/${storeA}`,
      'biz_a',
      branchBody({ temporarilyClosed: true, location: null }),
    );
    expect(closed.body.branch).toMatchObject({ temporarilyClosed: true, location: null });
  });

  it('rejects a bad branch body, an unknown region and a foreign store', async () => {
    expect((await call('PUT', `/branches/${storeA}`, 'biz_a', { name: '' })).status).toBe(400);
    const region = await call(
      'PUT',
      `/branches/${storeA}`,
      'biz_a',
      branchBody({ regionId: '01940000-0000-7000-8000-00000000ffff' }),
    );
    expect(region.status).toBe(400);
    expect((await call('PUT', `/branches/${storeB}`, 'biz_a', branchBody())).status).toBe(404);
    expect((await call('PUT', '/branches/not-a-uuid', 'biz_a', branchBody())).status).toBe(404);
    expect((await call('GET', '/branches', 'biz_b')).body.branches[0].name).toBe('Bosh');
  });

  it('replaces working hours as a whole and refuses overlaps', async () => {
    const hours = {
      weekly: [
        { weekday: 1, startMinute: 540, durationMinutes: 240, serviceType: null },
        { weekday: 1, startMinute: 840, durationMinutes: 240, serviceType: null },
        { weekday: 6, startMinute: 1320, durationMinutes: 240, serviceType: null },
      ],
      special: [{ date: '2026-12-31', intervals: [], serviceType: null, note: 'Yangi yil' }],
    };
    const saved = await call('PUT', `/branches/${storeA}/hours`, 'biz_mgr', hours);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.branch.hours).toEqual(hours);
    // Hours do not reset the profile saved earlier.
    expect(saved.body.branch.name).toBe('Guzar markazi');

    const overlap = await call('PUT', `/branches/${storeA}/hours`, 'biz_a', {
      weekly: [
        { weekday: 1, startMinute: 540, durationMinutes: 240, serviceType: null },
        { weekday: 1, startMinute: 600, durationMinutes: 60, serviceType: null },
      ],
      special: [],
    });
    expect(overlap.status).toBe(400);
    expect((await call('GET', '/branches', 'biz_a')).body.branches[0].hours).toEqual(hours);

    // Hours saved first create an unlisted profile named after the store.
    const first = await call('PUT', `/branches/${storeB}/hours`, 'biz_b', {
      weekly: [],
      special: [],
    });
    expect(first.status).toBe(200);
    expect(first.body.branch).toMatchObject({ name: 'Bosh', isActive: true });
    expect((await call('PUT', `/branches/${storeA}/hours`, 'biz_b', hours)).status).toBe(404);
  });

  it('keeps the runtime role from writing business types', async () => {
    await expect(
      appConn.pool.query(`UPDATE business_types SET is_active = false WHERE key = 'shop'`),
    ).rejects.toThrow(/permission denied/);
  });
});
