import {
  CloudAuthStore,
  CloudEventWriter,
  CloudSyncPushStore,
  CloudTenantStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
  tashkentMinuteOfDay,
  withPgTenantContext,
} from '@mezon/db-cloud';
import { type UuidV7, unixMsFromBigInt } from '@mezon/domain';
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

describePg('@mezon/cloud - V2 online shop (public window, orders, cabinet)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  const idGen = new DeterministicUuidV7Generator();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const ownerA = idGen.nextId();
  const managerA = idGen.nextId();
  const hubOwnerA = idGen.nextId();
  const productA = idGen.nextId();
  const variantProduct = idGen.nextId();
  const productB = idGen.nextId();
  const nowMs = unixMsFromBigInt(1_795_000_000_000n);
  const password = 'Kabinet2026!';

  const productPayload = (org: UuidV7, id: UuidV7, name: string, hasVariants = false) => ({
    id,
    organizationId: org,
    categoryId: null,
    sku: null,
    skuSearch: null,
    name,
    nameSearch: name.toLowerCase(),
    unit: 'dona',
    unlimited: false,
    minStock: null,
    hasVariants,
    trackBatches: false,
    salePrice: '1000000',
    mxik: null,
    packageCode: null,
    vatRateBp: 1200,
    deviceId: id,
    hlc: '',
    createdAtMs: String(nowMs),
    updatedAtMs: String(nowMs),
    deletedAtMs: null,
  });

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
    // Products (and one hub user) arrive the normal way: as sync events.
    const writer = new CloudEventWriter(appConn.pool, new CloudSyncPushStore(appConn.pool), idGen);
    const seeded = await writer.write({
      organizationId: orgA,
      nowMs,
      commands: [
        {
          entity: 'products',
          entityId: productA,
          type: 'product.created',
          payload: { ...productPayload(orgA, productA, 'Non'), unlimited: true },
        },
        {
          entity: 'products',
          entityId: variantProduct,
          type: 'product.created',
          payload: productPayload(orgA, variantProduct, 'Futbolka'),
        },
        {
          entity: 'users',
          entityId: hubOwnerA,
          type: 'user.created',
          payload: {
            id: hubOwnerA,
            organizationId: orgA,
            username: 'ega_hub',
            fullName: 'Ega (kassa)',
            role: 'owner',
            isActive: true,
            deviceId: hubOwnerA,
            hlc: '',
            createdAtMs: String(nowMs),
            updatedAtMs: String(nowMs),
            deletedAtMs: null,
          },
        },
      ],
    });
    expect(seeded.results.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);
    const seededB = await writer.write({
      organizationId: orgB,
      nowMs,
      commands: [
        {
          entity: 'products',
          entityId: productB,
          type: 'product.created',
          payload: productPayload(orgB, productB, 'Boshqa'),
        },
      ],
    });
    expect(seededB.results[0].status).toBe('accepted');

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
      clock: { nowMs: () => nowMs },
      idGen,
      settingsCacheTtlMs: 0,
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
  const shopBody = { slug: 'non-uyi', title: 'Non uyi', phone: '+998901234567', isEnabled: true };
  const order = (
    lines: { productId: string; qty: string }[],
    extra: Record<string, unknown> = {},
  ) => ({
    customerName: 'Aziz',
    customerPhone: '+998 90 111 22 33',
    fulfilment: 'pickup',
    lines,
    ...extra,
  });

  it('a shop that does not exist or is off is a 404 to the public', async () => {
    expect((await call('GET', '/api/v1/public/shops/non-uyi')).statusCode).toBe(404);
    const h = await auth('kab_a@guzar.uz');
    const off = await call('PUT', '/api/v1/admin/shop', { ...shopBody, isEnabled: false }, h);
    expect(off.statusCode, off.payload).toBe(200);
    expect((await call('GET', '/api/v1/public/shops/non-uyi')).statusCode).toBe(404);
    expect((await call('POST', '/api/v1/public/shops/non-uyi/orders', order([]))).statusCode).toBe(
      404,
    );
  });

  it('the slug belongs to one organization only', async () => {
    const h = await auth('kab_a@guzar.uz');
    expect((await call('PUT', '/api/v1/admin/shop', shopBody, h)).statusCode).toBe(200);
    const other = await call('PUT', '/api/v1/admin/shop', shopBody, await auth('kab_b@guzar.uz'));
    expect(other.statusCode).toBe(400);
    expect(
      (await call('PUT', '/api/v1/admin/shop', { ...shopBody, slug: 'Bad Slug!' }, h)).statusCode,
    ).toBe(400);
  });

  it('only published products are on the window; no stock numbers, no other org', async () => {
    const h = await auth('kab_a@guzar.uz');
    let pub = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
      products: { id: string; available: boolean }[];
    };
    expect(pub.products).toEqual([]);
    const put = await call(
      'PUT',
      '/api/v1/admin/shop/products',
      { productIds: [productA, variantProduct, productB], isPublished: true },
      h,
    );
    expect(JSON.parse(put.payload)).toEqual({ changed: 2 }); // productB is another org's
    pub = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as typeof pub;
    expect(pub.products.map((p) => [p.id, p.available]).sort()).toEqual(
      [
        [productA, true],
        [variantProduct, false],
      ].sort(),
    );
    expect(JSON.stringify(pub)).not.toMatch(/stock|cost|organization/i);
  });

  it('C21: a synced product photo shows on the window; hidden goods keep theirs private', async () => {
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff,
      0xd9,
    ]);
    const writer = new CloudEventWriter(appConn.pool, new CloudSyncPushStore(appConn.pool), idGen);
    const imagePayload = (productId: UuidV7) => {
      const id = idGen.nextId();
      return {
        entity: 'product_images',
        entityId: id,
        type: 'product_image.created',
        payload: {
          id,
          organizationId: orgA,
          productId,
          mime: 'image/jpeg',
          dataBase64: jpeg.toString('base64'),
          byteSize: jpeg.length,
          deviceId: id,
          hlc: '',
          createdAtMs: String(nowMs),
          updatedAtMs: String(nowMs),
          deletedAtMs: null,
        },
      };
    };
    const res = await writer.write({
      organizationId: orgA,
      nowMs,
      commands: [imagePayload(productA), imagePayload(variantProduct)],
    });
    expect(res.results.map((r) => r.status)).toEqual(['accepted', 'accepted']);

    const pub = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
      products: { id: string; image?: string | null }[];
    };
    const non = pub.products.find((p) => p.id === productA);
    expect(non?.image).toContain(`/products/${productA}/image?v=`);
    const img = await call('GET', non?.image ?? '/x');
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(Buffer.compare(img.rawPayload, jpeg)).toBe(0);

    // unpublish the shirt: its photo is no longer public
    const h = await auth('kab_a@guzar.uz');
    await call(
      'PUT',
      '/api/v1/admin/shop/products',
      { productIds: [variantProduct], isPublished: false },
      h,
    );
    expect(
      (await call('GET', `/api/v1/public/shops/non-uyi/products/${variantProduct}/image`))
        .statusCode,
    ).toBe(404);
    await call(
      'PUT',
      '/api/v1/admin/shop/products',
      { productIds: [variantProduct], isPublished: true },
      h,
    );
  });

  it('an order is priced by the server, refuses unavailable goods, and shows only with its token', async () => {
    const tamper = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([{ productId: productA, qty: '2000' }], { price: '1' }),
    );
    expect(tamper.statusCode).toBe(400);
    const none = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([{ productId: variantProduct, qty: '1000' }]),
    );
    expect(none.statusCode).toBe(409);
    const half = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([{ productId: productA, qty: '500' }]),
    );
    expect(half.statusCode).toBe(400);
    const ok = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([
        { productId: productA, qty: '1000' },
        { productId: productA, qty: '1000' },
      ]),
    );
    expect(ok.statusCode, ok.payload).toBe(201);
    const placed = JSON.parse(ok.payload) as {
      order: { id: string; orderNo: number; total: string; status: string; customerPhone: string };
      accessToken: string;
    };
    expect(placed.order).toMatchObject({
      orderNo: 1,
      total: '2000000',
      status: 'new',
      customerPhone: '+998901112233',
    });
    const seen = await call(
      'GET',
      `/api/v1/public/shops/non-uyi/orders/${placed.order.id}?t=${placed.accessToken}`,
    );
    expect(seen.statusCode).toBe(200);
    const wrong = await call(
      'GET',
      `/api/v1/public/shops/non-uyi/orders/${placed.order.id}?t=${'x'.repeat(24)}`,
    );
    expect(wrong.statusCode).toBe(404);
  });

  it('cabinet: the owner sees and moves the order forward; another org sees nothing', async () => {
    const h = await auth('kab_mgr@guzar.uz');
    const list = JSON.parse(
      (await call('GET', '/api/v1/admin/shop/orders', undefined, h)).payload,
    ) as {
      orders: { id: string; status: string }[];
    };
    expect(list.orders).toHaveLength(1);
    const id = list.orders[0].id;
    const acc = await call(
      'POST',
      `/api/v1/admin/shop/orders/${id}/status`,
      { status: 'accepted' },
      h,
    );
    expect(JSON.parse(acc.payload)).toMatchObject({ order: { status: 'accepted' } });
    const back = await call('POST', `/api/v1/admin/shop/orders/${id}/status`, { status: 'new' }, h);
    expect(back.statusCode).toBe(409);
    const b = await call(
      'GET',
      '/api/v1/admin/shop/orders?status=all',
      undefined,
      await auth('kab_b@guzar.uz'),
    );
    expect(JSON.parse(b.payload)).toEqual({ orders: [] });
    const foreign = await call(
      'POST',
      `/api/v1/admin/shop/orders/${id}/status`,
      { status: 'cancelled' },
      await auth('kab_b@guzar.uz'),
    );
    expect(foreign.statusCode).toBe(404);
  });
  it('merchant settings: fulfilment modes and minimum order, per business and per branch', async () => {
    const h = await auth('kab_a@guzar.uz');
    const storeA = await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      const r = await c.query<{ id: string }>(
        'SELECT id FROM cloud_stores WHERE organization_id = $1 ORDER BY created_at_ms LIMIT 1',
        [orgA],
      );
      return r.rows[0].id;
    });
    const storeB = await withPgTenantContext(adminConn.pool, orgB, async (_tx, c) => {
      const r = await c.query<{ id: string }>(
        'SELECT id FROM cloud_stores WHERE organization_id = $1 LIMIT 1',
        [orgB],
      );
      return r.rows[0].id;
    });
    type View = { key: string; value: unknown; source: string; storeValue: unknown };
    const list = async (q = '') =>
      (
        JSON.parse((await call('GET', `/api/v1/admin/settings${q}`, undefined, h)).payload) as {
          settings: View[];
        }
      ).settings;
    const modes = (await list()).find((x) => x.key === 'shop.fulfilment.modes');
    expect(modes).toMatchObject({ value: ['pickup', 'delivery'], source: 'default' });
    // Platform-only keys are not offered and cannot be set from the cabinet.
    expect((await list()).some((x) => x.key === 'identity.code.length')).toBe(false);
    const foreignKey = await call(
      'PUT',
      '/api/v1/admin/settings/identity.code.length',
      { value: 6 },
      h,
    );
    expect(foreignKey.statusCode).toBe(404);
    const badValue = await call(
      'PUT',
      '/api/v1/admin/settings/shop.fulfilment.modes',
      { value: ['ship'] },
      h,
    );
    expect(badValue.statusCode).toBe(400);
    const otherBranch = await call(
      'PUT',
      '/api/v1/admin/settings/shop.fulfilment.modes',
      { value: ['pickup'], storeId: storeB },
      h,
    );
    expect(otherBranch.statusCode).toBe(400);
    expect(JSON.parse(otherBranch.payload)).toMatchObject({ code: 'STORE_NOT_FOUND' });

    // The business offers pickup only.
    const org = await call(
      'PUT',
      '/api/v1/admin/settings/shop.fulfilment.modes',
      { value: ['pickup'] },
      h,
    );
    expect(org.statusCode, org.payload).toBe(200);
    expect(JSON.parse(org.payload)).toMatchObject({ setting: { source: 'organization' } });
    let pub = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
      shop: { fulfilmentModes: string[]; minOrderTotal: string };
    };
    expect(pub.shop).toMatchObject({ fulfilmentModes: ['pickup'], minOrderTotal: '0' });
    const delivery = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([{ productId: productA, qty: '1000' }], {
        fulfilment: 'delivery',
        address: 'Bozor yonida 5',
      }),
    );
    expect(delivery.statusCode).toBe(400);
    expect(JSON.parse(delivery.payload)).toMatchObject({ code: 'FULFILMENT_NOT_OFFERED' });

    // The shop's branch overrides it: delivery only there.
    const branch = await call(
      'PUT',
      '/api/v1/admin/settings/shop.fulfilment.modes',
      { value: ['delivery'], storeId: storeA },
      h,
    );
    expect(branch.statusCode, branch.payload).toBe(200);
    expect(
      (await list(`?storeId=${storeA}`)).find((x) => x.key === 'shop.fulfilment.modes'),
    ).toMatchObject({
      value: ['delivery'],
      source: 'store',
      storeValue: ['delivery'],
    });
    const pickup = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([{ productId: productA, qty: '1000' }]),
    );
    expect(JSON.parse(pickup.payload)).toMatchObject({ code: 'FULFILMENT_NOT_OFFERED' });

    // Minimum order 20 000 so'm: one loaf (10 000) is refused, two pass.
    const min = await call(
      'PUT',
      '/api/v1/admin/settings/shop.orders.min_total_tiyin',
      { value: 2_000_000 },
      h,
    );
    expect(min.statusCode, min.payload).toBe(200);
    pub = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as typeof pub;
    expect(pub.shop.minOrderTotal).toBe('2000000');
    const small = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([{ productId: productA, qty: '1000' }], {
        fulfilment: 'delivery',
        address: 'Bozor yonida 5',
      }),
    );
    expect(small.statusCode).toBe(400);
    expect(JSON.parse(small.payload)).toMatchObject({ code: 'ORDER_BELOW_MINIMUM' });
    const enough = await call(
      'POST',
      '/api/v1/public/shops/non-uyi/orders',
      order([{ productId: productA, qty: '2000' }], {
        fulfilment: 'delivery',
        address: 'Bozor yonida 5',
      }),
    );
    expect(enough.statusCode, enough.payload).toBe(201);

    // Clearing the overrides brings the defaults back.
    for (const [key, storeId] of [
      ['shop.fulfilment.modes', storeA],
      ['shop.fulfilment.modes', null],
      ['shop.orders.min_total_tiyin', null],
    ] as const) {
      const r = await call(
        'PUT',
        `/api/v1/admin/settings/${key}`,
        { value: null, ...(storeId ? { storeId } : {}) },
        h,
      );
      expect(r.statusCode, r.payload).toBe(200);
    }
    pub = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as typeof pub;
    expect(pub.shop).toMatchObject({ fulfilmentModes: ['pickup', 'delivery'], minOrderTotal: '0' });
  });
  it('branch prices: the shop branch price and stop list reach the window and the order', async () => {
    const h = await auth('kab_a@guzar.uz');
    const storeOf = async (org: UuidV7) =>
      withPgTenantContext(adminConn.pool, org, async (_tx, c) => {
        const r = await c.query<{ id: string }>(
          'SELECT id FROM cloud_stores WHERE organization_id = $1 ORDER BY created_at_ms LIMIT 1',
          [org],
        );
        return r.rows[0].id;
      });
    const storeA = await storeOf(orgA);
    const storeB = await storeOf(orgB);
    const url = `/api/v1/admin/products/${productA}/branch-prices`;
    const price = async () =>
      (
        JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
          products: { id: string; price: string }[];
        }
      ).products.find((p) => p.id === productA)?.price;
    expect(await price()).toBe('1000000');

    expect(
      (await call('PUT', `${url}/${storeB}`, { salePrice: '1', isAvailable: true }, h)).statusCode,
    ).toBe(404);
    expect(
      (await call('PUT', `${url}/${storeA}`, { salePrice: '-5', isAvailable: true }, h)).statusCode,
    ).toBe(400);

    const set = await call(
      'PUT',
      `${url}/${storeA}`,
      { salePrice: '900000', isAvailable: true },
      h,
    );
    expect(set.statusCode, set.payload).toBe(200);
    expect(JSON.parse(set.payload)).toMatchObject({
      override: { storeId: storeA, salePrice: '900000' },
    });
    const view = JSON.parse((await call('GET', url, undefined, h)).payload) as {
      salePrice: string;
      overrides: unknown[];
    };
    expect(view).toMatchObject({ salePrice: '1000000', overrides: [{ salePrice: '900000' }] });
    expect(await price()).toBe('900000');
    // Another client address: the order endpoint is rate-limited per address.
    const placeFrom = (payload: unknown) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/public/shops/non-uyi/orders',
        payload: payload as Record<string, unknown>,
        remoteAddress: '10.20.30.40',
      });
    const placed = await placeFrom(order([{ productId: productA, qty: '2000' }]));
    expect(placed.statusCode, placed.payload).toBe(201);
    expect(JSON.parse(placed.payload)).toMatchObject({ order: { total: '1800000' } });

    // Stop list: off sale at the branch, so hidden and not orderable.
    const off = await call(
      'PUT',
      `${url}/${storeA}`,
      { salePrice: '900000', isAvailable: false },
      h,
    );
    expect(off.statusCode, off.payload).toBe(200);
    expect(await price()).toBeUndefined();
    const refused = await placeFrom(order([{ productId: productA, qty: '1000' }]));
    expect(refused.statusCode).toBe(409);

    // Clearing brings the organization price back.
    const clear = await call('PUT', `${url}/${storeA}`, { salePrice: null, isAvailable: true }, h);
    expect(JSON.parse(clear.payload)).toEqual({ override: null });
    expect(await price()).toBe('1000000');
  });

  it('sale rules: age, quantity step, pickup only, kassa-only and prescription goods', async () => {
    const h = await auth('kab_a@guzar.uz');
    const url = `/api/v1/admin/products/${productA}/sale-rules`;
    const none = {
      minAge: null,
      prescriptionRequired: false,
      onlineSaleAllowed: true,
      deliveryAllowed: true,
      qtyStep: null,
      minQty: null,
      approxWeight: false,
      markingRequired: false,
      licenceKind: null,
    };
    const initial = await call('GET', url, undefined, h);
    expect(initial.statusCode, initial.payload).toBe(200);
    expect(JSON.parse(initial.payload)).toEqual({ rules: { productId: productA, ...none } });
    expect((await call('PUT', url, { ...none, minAge: 150 }, h)).statusCode).toBe(400);

    const rules = { ...none, minAge: 18, deliveryAllowed: false, qtyStep: '2000', minQty: '2000' };
    const set = await call('PUT', url, rules, h);
    expect(set.statusCode, set.payload).toBe(200);
    expect(JSON.parse(set.payload)).toEqual({ rules: { productId: productA, ...rules } });

    const shop = async () =>
      JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
        shop: { ageConfirmationRequired?: boolean };
        products: { id: string; minAge?: number | null; qtyStep?: string | null }[];
      };
    const listed = await shop();
    expect(listed.shop.ageConfirmationRequired).toBe(true);
    expect(listed.products.find((p) => p.id === productA)).toMatchObject({
      minAge: 18,
      qtyStep: '2000',
      minQty: '2000',
      deliveryAllowed: false,
    });

    const placeFrom = (payload: unknown) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/public/shops/non-uyi/orders',
        payload: payload as Record<string, unknown>,
        remoteAddress: '10.20.30.41',
      });
    const codeOf = async (payload: unknown) => {
      const r = await placeFrom(payload);
      return [r.statusCode, (JSON.parse(r.payload) as { code?: string }).code];
    };
    const two = [{ productId: productA, qty: '2000' }];
    expect(await codeOf(order(two))).toEqual([400, 'AGE_CONFIRMATION_REQUIRED']);
    expect(
      await codeOf(order([{ productId: productA, qty: '3000' }], { ageConfirmed: true })),
    ).toEqual([400, 'QTY_RULE_VIOLATION']);
    expect(
      await codeOf(
        order(two, { ageConfirmed: true, fulfilment: 'delivery', address: 'Chilonzor 5-uy' }),
      ),
    ).toEqual([400, 'DELIVERY_NOT_ALLOWED']);
    const ok = await placeFrom(order(two, { ageConfirmed: true }));
    expect(ok.statusCode, ok.payload).toBe(201);

    // Prescription goods stay off the window until the merchant allows them online.
    expect((await call('PUT', url, { ...none, prescriptionRequired: true }, h)).statusCode).toBe(
      200,
    );
    expect((await shop()).products.some((p) => p.id === productA)).toBe(false);
    const allow = await call(
      'PUT',
      '/api/v1/admin/settings/shop.prescription.online_allowed',
      { value: true },
      h,
    );
    expect(allow.statusCode, allow.payload).toBe(200);
    expect((await shop()).products.some((p) => p.id === productA)).toBe(true);
    await call(
      'PUT',
      '/api/v1/admin/settings/shop.prescription.online_allowed',
      { value: null },
      h,
    );

    // Kassa only: hidden online and refused by the order.
    expect((await call('PUT', url, { ...none, onlineSaleAllowed: false }, h)).statusCode).toBe(200);
    expect((await shop()).products.some((p) => p.id === productA)).toBe(false);
    expect((await placeFrom(order([{ productId: productA, qty: '1000' }]))).statusCode).toBe(409);

    // "No restriction" removes the rules.
    const cleared = await call('PUT', url, none, h);
    expect(JSON.parse(cleared.payload)).toEqual({ rules: { productId: productA, ...none } });
    expect((await shop()).products.some((p) => p.id === productA)).toBe(true);
  });

  it('branch without a kassa: stock in and out in the cabinet, phone orders take goods out', async () => {
    const h = await auth('kab_a@guzar.uz');
    const storeA = await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      const r = await c.query<{ id: string }>(
        'SELECT id FROM cloud_stores WHERE organization_id = $1 ORDER BY created_at_ms LIMIT 1',
        [orgA],
      );
      return r.rows[0].id;
    });
    const sugar = idGen.nextId();
    const writer = new CloudEventWriter(appConn.pool, new CloudSyncPushStore(appConn.pool), idGen);
    const seeded = await writer.write({
      organizationId: orgA,
      nowMs,
      commands: [
        {
          entity: 'products',
          entityId: sugar,
          type: 'product.created',
          payload: productPayload(orgA, sugar, 'Shakar 1 kg'),
        },
      ],
    });
    expect(seeded.results.every((r) => r.status === 'accepted')).toBe(true);
    await call('PUT', '/api/v1/admin/shop/products', { productIds: [sugar], isPublished: true }, h);

    const stock = async () => {
      const r = await call('GET', `/api/v1/admin/stock?storeId=${storeA}`, undefined, h);
      expect(r.statusCode, r.payload).toBe(200);
      const body = JSON.parse(r.payload) as {
        hasKassa: boolean;
        items: { productId: string; qty: string; avgCost: string | null }[];
        moves: { reason: string }[];
      };
      return { ...body, sugar: body.items.find((i) => i.productId === sugar) };
    };
    expect((await stock()).sugar).toMatchObject({ qty: '0', avgCost: null });
    expect((await stock()).hasKassa).toBe(false);

    const move = (payload: object) => call('POST', '/api/v1/admin/stock/moves', payload, h);
    const received = await move({
      storeId: storeA,
      kind: 'receive',
      reason: 'purchase',
      note: 'Ulgurji bozordan',
      lines: [{ productId: sugar, qty: '10000', unitCost: '500000' }],
    });
    expect(received.statusCode, received.payload).toBe(201);
    expect((await stock()).sugar).toMatchObject({ qty: '10000', avgCost: '500000' });

    const tooMuch = await move({
      storeId: storeA,
      kind: 'writeoff',
      reason: 'damaged',
      lines: [{ productId: sugar, qty: '12000' }],
    });
    expect(tooMuch.statusCode).toBe(409);
    expect(
      (
        await move({
          storeId: storeA,
          kind: 'writeoff',
          reason: 'sale',
          lines: [{ productId: sugar, qty: '1000' }],
        })
      ).statusCode,
    ).toBe(400);
    const halfUnit = await move({
      storeId: storeA,
      kind: 'receive',
      reason: 'purchase',
      lines: [{ productId: sugar, qty: '1500', unitCost: '1' }],
    });
    expect(halfUnit.statusCode).toBe(400);
    const damaged = await move({
      storeId: storeA,
      kind: 'writeoff',
      reason: 'damaged',
      lines: [{ productId: sugar, qty: '2000' }],
    });
    expect(damaged.statusCode, damaged.payload).toBe(201);
    expect((await stock()).sugar).toMatchObject({ qty: '8000', avgCost: '500000' });

    // A phone order taken in the cabinet; the goods leave stock when it is handed over.
    const phoneOrder = async () => {
      const r = await call(
        'POST',
        '/api/v1/admin/shop/orders',
        {
          customerName: 'Dilnoza',
          customerPhone: '+998 90 555 44 33',
          fulfilment: 'pickup',
          lines: [{ productId: sugar, qty: '3000' }],
        },
        h,
      );
      expect(r.statusCode, r.payload).toBe(201);
      return JSON.parse(r.payload) as { order: { id: string; channel: string } };
    };
    const status = async (id: string, next: string) => {
      const r = await call('POST', `/api/v1/admin/shop/orders/${id}/status`, { status: next }, h);
      expect(r.statusCode, r.payload).toBe(200);
    };
    const first = await phoneOrder();
    expect(first.order.channel).toBe('cabinet');
    await status(first.order.id, 'accepted');
    await status(first.order.id, 'ready');
    expect((await stock()).sugar?.qty).toBe('8000');
    await status(first.order.id, 'done');
    expect((await stock()).sugar?.qty).toBe('5000');

    // Setting: take the goods out on acceptance; a cancellation puts them back.
    const setting = await call(
      'PUT',
      '/api/v1/admin/settings/shop.orders.stock_deduct_on',
      { value: 'accepted' },
      h,
    );
    expect(setting.statusCode, setting.payload).toBe(200);
    const second = await phoneOrder();
    await status(second.order.id, 'accepted');
    expect((await stock()).sugar?.qty).toBe('2000');
    await status(second.order.id, 'cancelled');
    const after = await stock();
    expect(after.sugar).toMatchObject({ qty: '5000', avgCost: '500000' });
    expect(after.moves.slice(0, 2).map((m) => m.reason)).toEqual(['return', 'sale']);
    await call('PUT', '/api/v1/admin/settings/shop.orders.stock_deduct_on', { value: null }, h);

    // Once a kassa is paired, the kassa keeps the stock: the cabinet only shows it.
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      await c.query(
        `INSERT INTO cloud_devices (id, organization_id, store_id, device_id, name, platform, app_version, status, last_seen_at_ms, created_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, $4, 'Kassa 1', 'windows', '1.0.0', 'active', $5, $5, $5)`,
        [idGen.nextId(), orgA, storeA, idGen.nextId(), String(nowMs)],
      );
    });
    expect((await stock()).hasKassa).toBe(true);
    const refused = await move({
      storeId: storeA,
      kind: 'receive',
      reason: 'purchase',
      lines: [{ productId: sugar, qty: '1000', unitCost: '1' }],
    });
    expect(refused.statusCode).toBe(409);
  });

  it('own delivery: fee, free-from, zones with minimum, payment methods and the courier', async () => {
    const h = await auth('kab_a@guzar.uz');
    const setting = async (key: string, value: unknown) => {
      const r = await call('PUT', `/api/v1/admin/settings/${key}`, { value }, h);
      expect(r.statusCode, r.payload).toBe(200);
    };
    const place = async (extra: Record<string, unknown>, qty = '2000') => {
      const r = await server.inject({
        method: 'POST',
        url: '/api/v1/public/shops/non-uyi/orders',
        payload: order([{ productId: productA, qty }], {
          fulfilment: 'delivery',
          address: 'Yunusobod 4-kvartal',
          ...extra,
        }),
        remoteAddress: '10.20.30.42',
      });
      return {
        status: r.statusCode,
        body: JSON.parse(r.payload) as {
          code?: string;
          accessToken?: string;
          order?: { id: string; total: string; deliveryFee?: string; paymentMethod?: string };
        },
      };
    };
    await setting('shop.delivery.fee_tiyin', 1_500_000);
    const shop = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
      shop: { deliveryFee?: string; paymentMethods?: string[]; deliveryZones?: unknown[] };
    };
    expect(shop.shop).toMatchObject({
      deliveryFee: '1500000',
      paymentMethods: ['cash', 'card'],
      deliveryZones: [],
    });

    const first = await place({});
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.order).toMatchObject({
      total: '3500000',
      deliveryFee: '1500000',
      paymentMethod: 'cash',
    });
    expect((await place({ paymentMethod: 'transfer' })).body.code).toBe(
      'PAYMENT_METHOD_NOT_OFFERED',
    );

    await setting('shop.delivery.zones', [
      {
        id: 'markaz',
        name: 'Markaz',
        feeTiyin: 1_000_000,
        freeFromTiyin: 0,
        minOrderTiyin: 3_000_000,
      },
    ]);
    expect((await place({})).body.code).toBe('DELIVERY_ZONE_REQUIRED');
    expect((await place({ deliveryZone: 'markaz' })).body.code).toBe('ORDER_BELOW_MINIMUM');
    const zoned = await place({ deliveryZone: 'markaz', paymentMethod: 'card' }, '3000');
    expect(zoned.status, JSON.stringify(zoned.body)).toBe(201);
    expect(zoned.body.order).toMatchObject({ total: '4000000', deliveryFee: '1000000' });

    await setting('shop.delivery.free_from_tiyin', 3_000_000);
    const free = await place({ deliveryZone: 'markaz' }, '3000');
    expect(free.body.order).toMatchObject({ total: '3000000', deliveryFee: '0' });

    // The merchant's own courier: the customer sees who brings the order.
    const orderId = free.body.order!.id;
    const assigned = await call(
      'POST',
      `/api/v1/admin/shop/orders/${orderId}/courier`,
      { courier: { name: 'Jasur', phone: '+998 93 222 11 00' } },
      h,
    );
    expect(assigned.statusCode, assigned.payload).toBe(200);
    const tracked = await call(
      'GET',
      `/api/v1/public/shops/non-uyi/orders/${orderId}?t=${free.body.accessToken ?? ''}`,
    );
    expect(JSON.parse(tracked.payload)).toMatchObject({
      order: { courierName: 'Jasur', courierPhone: '+998932221100' },
    });

    for (const key of [
      'shop.delivery.fee_tiyin',
      'shop.delivery.free_from_tiyin',
      'shop.delivery.zones',
    ]) {
      await setting(key, null);
    }
  });

  it('courier link: offline steps arrive once, pickup marks ready, delivered closes the order', async () => {
    const h = await auth('kab_a@guzar.uz');
    const placed = await server.inject({
      method: 'POST',
      url: '/api/v1/public/shops/non-uyi/orders',
      payload: order([{ productId: productA, qty: '1000' }], {
        fulfilment: 'delivery',
        address: 'Chilonzor 9-kvartal',
      }),
      remoteAddress: '10.20.30.51',
    });
    expect(placed.statusCode, placed.payload).toBe(201);
    const orderId = (JSON.parse(placed.payload) as { order: { id: string } }).order.id;
    const assigned = await call(
      'POST',
      `/api/v1/admin/shop/orders/${orderId}/courier`,
      { courier: { name: 'Jasur', phone: '+998 93 222 11 00' } },
      h,
    );
    expect(assigned.statusCode, assigned.payload).toBe(200);
    const path = (JSON.parse(assigned.payload) as { courierPath: string }).courierPath;
    expect(path).toMatch(new RegExp(`^/kuryer/non-uyi/${orderId}\\?t=.{16,}$`));
    const t = new URL(`http://x${path}`).searchParams.get('t') ?? '';
    const courierUrl = `/api/v1/public/shops/non-uyi/courier/${orderId}`;

    expect((await call('GET', `${courierUrl}?t=wrong-token-123456789`)).statusCode).toBe(404);
    const view = await call('GET', `${courierUrl}?t=${t}`);
    expect(view.statusCode, view.payload).toBe(200);
    expect(JSON.parse(view.payload)).toMatchObject({
      shopTitle: 'Non uyi',
      order: { address: 'Chilonzor 9-kvartal', status: 'new' },
      events: [],
    });

    // Steps queued on the phone while offline, sent together (and once more after a timeout).
    const ev = (kind: string, at: bigint, extra: Record<string, unknown> = {}) => ({
      id: idGen.nextId(),
      kind,
      happenedAtMs: String(at),
      ...extra,
    });
    const picked = ev('picked_up', BigInt(nowMs) - 600_000n);
    const batch = { events: [picked] };
    const first = await call('POST', `${courierUrl}/events?t=${t}`, batch);
    expect(first.statusCode, first.payload).toBe(200);
    expect(JSON.parse(first.payload)).toMatchObject({ accepted: 1, order: { status: 'ready' } });
    const again = await call('POST', `${courierUrl}/events?t=${t}`, batch);
    expect(JSON.parse(again.payload)).toMatchObject({ accepted: 0, order: { status: 'ready' } });

    const done = await call('POST', `${courierUrl}/events?t=${t}`, {
      events: [
        ev('cash_collected', BigInt(nowMs) - 60_000n, { amount: '1000000' }),
        ev('delivered', BigInt(nowMs) - 59_000n),
      ],
    });
    expect(done.statusCode, done.payload).toBe(200);
    const doneBody = JSON.parse(done.payload) as {
      accepted: number;
      order: { status: string; cashCollected: string; deliveredAtMs: string };
      events: { kind: string }[];
    };
    expect(doneBody).toMatchObject({
      accepted: 2,
      order: {
        status: 'done',
        cashCollected: '1000000',
        deliveredAtMs: String(BigInt(nowMs) - 59_000n),
      },
    });
    expect(doneBody.events.map((e) => e.kind)).toEqual([
      'picked_up',
      'cash_collected',
      'delivered',
    ]);

    // A new courier gets a new link; the old one stops working.
    const placed2 = await server.inject({
      method: 'POST',
      url: '/api/v1/public/shops/non-uyi/orders',
      payload: order([{ productId: productA, qty: '1000' }], {
        fulfilment: 'delivery',
        address: 'Chilonzor 9-kvartal',
      }),
      remoteAddress: '10.20.30.52',
    });
    const id2 = (JSON.parse(placed2.payload) as { order: { id: string } }).order.id;
    const courierPath = async (name: string) =>
      (
        JSON.parse(
          (await call('POST', `/api/v1/admin/shop/orders/${id2}/courier`, { courier: { name } }, h))
            .payload,
        ) as { courierPath: string }
      ).courierPath;
    const oldPath = await courierPath('Jasur');
    const newPath = await courierPath('Bobur');
    expect(
      (
        await call(
          'GET',
          oldPath.replace('/kuryer/non-uyi/', '/api/v1/public/shops/non-uyi/courier/'),
        )
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await call(
          'GET',
          newPath.replace('/kuryer/non-uyi/', '/api/v1/public/shops/non-uyi/courier/'),
        )
      ).statusCode,
    ).toBe(200);

    // The merchant may keep the closing for staff.
    const off = await call(
      'PUT',
      '/api/v1/admin/settings/shop.courier.delivered_closes_order',
      { value: false },
      h,
    );
    expect(off.statusCode, off.payload).toBe(200);
    const t2 = new URL(`http://x${newPath}`).searchParams.get('t') ?? '';
    const kept = await call('POST', `/api/v1/public/shops/non-uyi/courier/${id2}/events?t=${t2}`, {
      events: [ev('delivered', BigInt(nowMs))],
    });
    expect(JSON.parse(kept.payload)).toMatchObject({ order: { status: 'new' } });
    await call(
      'PUT',
      '/api/v1/admin/settings/shop.courier.delivered_closes_order',
      { value: null },
      h,
    );
  });

  it('kassa: the branch device sees its shop orders, moves them and sets a courier', async () => {
    const h = await auth('kab_a@guzar.uz');
    const storeA = await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      const r = await c.query<{ store_id: string }>(
        'SELECT store_id FROM cloud_shops WHERE organization_id = $1',
        [orgA],
      );
      return r.rows[0].store_id;
    });
    const code = await call(
      'POST',
      '/api/v1/devices/pairing-codes',
      { storeId: storeA, name: 'Kassa' },
      h,
    );
    expect(code.statusCode, code.payload).toBe(201);
    const pair = await call('POST', '/api/v1/devices/pair', {
      code: (JSON.parse(code.payload) as { code: string }).code,
      deviceId: idGen.nextId(),
      platform: 'windows',
      appVersion: '1.0.0',
    });
    expect(pair.statusCode, pair.payload).toBe(201);
    const device = {
      authorization: `Bearer ${(JSON.parse(pair.payload) as { deviceToken: string }).deviceToken}`,
    };

    expect((await call('GET', '/api/v1/devices/shop-orders')).statusCode).toBe(401);
    const placed = await server.inject({
      method: 'POST',
      url: '/api/v1/public/shops/non-uyi/orders',
      payload: order([{ productId: productA, qty: '1000' }]),
      remoteAddress: '10.20.30.61',
    });
    const id = (JSON.parse(placed.payload) as { order: { id: string } }).order.id;
    const list = async () =>
      JSON.parse((await call('GET', '/api/v1/devices/shop-orders', undefined, device)).payload) as {
        enabled: boolean;
        pollSeconds: number;
        orders: { id: string; status: string }[];
      };
    const first = await list();
    expect(first).toMatchObject({ enabled: true, pollSeconds: 20 });
    expect(first.orders.find((x) => x.id === id)?.status).toBe('new');

    const moved = await call(
      'POST',
      `/api/v1/devices/shop-orders/${id}/status`,
      { status: 'accepted' },
      device,
    );
    expect(moved.statusCode, moved.payload).toBe(200);
    // The same step sent again after a lost answer is a conflict the kassa can drop.
    const dup = await call(
      'POST',
      `/api/v1/devices/shop-orders/${id}/status`,
      { status: 'accepted' },
      device,
    );
    expect(dup.statusCode).toBe(409);
    const courier = await call(
      'POST',
      `/api/v1/devices/shop-orders/${id}/courier`,
      { courier: { name: 'Sardor' } },
      device,
    );
    expect(courier.statusCode, courier.payload).toBe(200);
    expect((JSON.parse(courier.payload) as { courierPath: string }).courierPath).toMatch(
      /^\/kuryer\//,
    );

    // Another organization's order is not the kassa's business.
    expect(
      (
        await call(
          'POST',
          `/api/v1/devices/shop-orders/${idGen.nextId()}/status`,
          { status: 'accepted' },
          device,
        )
      ).statusCode,
    ).toBe(404);

    await call('PUT', '/api/v1/admin/settings/shop.kassa.orders_enabled', { value: false }, h);
    expect(await list()).toMatchObject({ enabled: false, orders: [] });
    await call('PUT', '/api/v1/admin/settings/shop.kassa.orders_enabled', { value: null }, h);
  });

  it('prepared food: modifiers priced by the server, stop list, served hours and shop hours', async () => {
    const h = await auth('kab_a@guzar.uz');
    const minute = tashkentMinuteOfDay(nowMs);
    const menu = (from: number | null, to: number | null) => ({
      modifierGroups: [
        {
          id: 'size',
          name: 'Hajmi',
          min: 1,
          max: 1,
          options: [
            { id: 'small', name: 'Kichik', price: '0' },
            { id: 'big', name: 'Katta', price: '500000' },
          ],
        },
        {
          id: 'extra',
          name: 'Qo‘shimcha',
          min: 0,
          max: 2,
          options: [
            { id: 'cheese', name: 'Pishloq', price: '200000' },
            { id: 'sauce', name: 'Sous', price: '100000', available: false },
          ],
        },
      ],
      availableFromMin: from,
      availableToMin: to,
      prepMinutes: 15,
    });
    const put = await call(
      'PUT',
      `/api/v1/admin/shop/products/${productA}/menu`,
      menu(null, null),
      h,
    );
    expect(put.statusCode, put.payload).toBe(200);
    expect(
      (
        await call(
          'PUT',
          `/api/v1/admin/shop/products/${productA}/menu`,
          { ...menu(null, null), availableFromMin: 10 },
          h,
        )
      ).statusCode,
    ).toBe(400);

    const win = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
      shop: { openNow: boolean };
      products: { id: string; modifierGroups?: { id: string }[]; availableNow?: boolean }[];
    };
    expect(win.shop.openNow).toBe(true);
    const card = win.products.find((p) => p.id === productA);
    expect(card?.modifierGroups?.map((g) => g.id)).toEqual(['size', 'extra']);
    expect(card?.availableNow).toBe(true);

    let ip = 70;
    const place = async (options: string[] | undefined) => {
      ip += 1;
      const r = await server.inject({
        method: 'POST',
        url: '/api/v1/public/shops/non-uyi/orders',
        payload: order([{ productId: productA, qty: '2000', ...(options ? { options } : {}) }]),
        remoteAddress: `10.20.31.${ip}`,
      });
      return {
        status: r.statusCode,
        body: JSON.parse(r.payload) as {
          code?: string;
          order?: { total: string; lines: { price: string; options?: { name: string }[] }[] };
        },
      };
    };
    expect((await place(undefined)).body.code).toBe('OPTIONS_INVALID'); // size is required
    expect((await place(['small', 'big'])).body.code).toBe('OPTIONS_INVALID');
    expect((await place(['big', 'nope'])).body.code).toBe('OPTIONS_INVALID');
    expect((await place(['big', 'sauce'])).body.code).toBe('OPTION_NOT_AVAILABLE');
    const ok = await place(['big', 'cheese']);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    // 10 000 + 5 000 + 2 000 so'm per piece, two pieces.
    expect(ok.body.order).toMatchObject({ total: '3400000', lines: [{ price: '1700000' }] });
    expect(ok.body.order?.lines[0]?.options?.map((x) => x.name)).toEqual(['Katta', 'Pishloq']);

    // The kitchen has sauce again.
    const back = await call(
      'PUT',
      `/api/v1/admin/shop/products/${productA}/menu/options/sauce`,
      { available: true },
      h,
    );
    expect(back.statusCode, back.payload).toBe(200);
    expect((await place(['small', 'sauce'])).status).toBe(201);

    // Served hours that exclude now: not orderable, shown as not available now.
    await call(
      'PUT',
      `/api/v1/admin/shop/products/${productA}/menu`,
      menu((minute + 60) % 1440, (minute + 120) % 1440),
      h,
    );
    expect((await place(['small'])).body.code).toBe('NOT_SERVED_NOW');
    const later = JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
      products: { id: string; availableNow?: boolean }[];
    };
    expect(later.products.find((p) => p.id === productA)?.availableNow).toBe(false);
    // A window that ends right now; then one that starts now.
    await call(
      'PUT',
      `/api/v1/admin/shop/products/${productA}/menu`,
      menu((minute + 1) % 1440, minute),
      h,
    );
    expect((await place(['small'])).body.code).toBe('NOT_SERVED_NOW');
    await call(
      'PUT',
      `/api/v1/admin/shop/products/${productA}/menu`,
      menu(minute, (minute + 1) % 1440),
      h,
    );
    expect((await place(['small'])).status).toBe(201);

    // Shop hours: closed now refuses, unless it takes orders for later.
    const setting = async (key: string, value: unknown) => {
      const r = await call('PUT', `/api/v1/admin/settings/${key}`, { value }, h);
      expect(r.statusCode, r.payload).toBe(200);
    };
    await setting('shop.hours.open_from_min', (minute + 60) % 1440);
    await setting('shop.hours.open_to_min', (minute + 120) % 1440);
    expect((await place(['small'])).body.code).toBe('SHOP_CLOSED');
    await setting('shop.hours.closed_accepts_orders', true);
    expect((await place(['small'])).status).toBe(201);
    for (const key of [
      'shop.hours.open_from_min',
      'shop.hours.open_to_min',
      'shop.hours.closed_accepts_orders',
    ]) {
      await setting(key, null);
    }
    await call(
      'PUT',
      `/api/v1/admin/shop/products/${productA}/menu`,
      { modifierGroups: [], availableFromMin: null, availableToMin: null, prepMinutes: null },
      h,
    );
    const menus = JSON.parse(
      (await call('GET', '/api/v1/admin/shop/menus', undefined, h)).payload,
    ) as { menus: { productId: string; modifierGroups: unknown[] }[] };
    expect(menus.menus.find((m) => m.productId === productA)?.modifierGroups).toEqual([]);
  });

  it('goods by weight: staff enter the scale, totals follow, overweight needs the customer', async () => {
    const h = await auth('kab_a@guzar.uz');
    const apple = idGen.nextId();
    const writer = new CloudEventWriter(appConn.pool, new CloudSyncPushStore(appConn.pool), idGen);
    const res = await writer.write({
      organizationId: orgA,
      nowMs,
      commands: [
        {
          entity: 'products',
          entityId: apple,
          type: 'product.created',
          payload: { ...productPayload(orgA, apple, 'Olma'), unit: 'kg', unlimited: true },
        },
      ],
    });
    expect(res.results[0]?.status).toBe('accepted');
    const pub = await call(
      'PUT',
      '/api/v1/admin/shop/products',
      { productIds: [apple], isPublished: true },
      h,
    );
    expect(pub.statusCode, pub.payload).toBe(200);

    const placed = await server.inject({
      method: 'POST',
      url: '/api/v1/public/shops/non-uyi/orders',
      payload: order([
        { productId: apple, qty: '1500' },
        { productId: productA, qty: '1000' },
      ]),
      remoteAddress: '10.20.32.1',
    });
    expect(placed.statusCode, placed.payload).toBe(201);
    const o = (
      JSON.parse(placed.payload) as {
        order: { id: string; total: string; lines: { id: string; productId: string }[] };
      }
    ).order;
    expect(o.total).toBe('2500000');
    const appleLine = o.lines.find((l) => l.productId === apple)!.id;
    const breadLine = o.lines.find((l) => l.productId === productA)!.id;
    const weigh = (lines: { lineId: string; qty: string }[], allowOver?: boolean) =>
      call(
        'POST',
        `/api/v1/admin/shop/orders/${o.id}/weights`,
        { lines, ...(allowOver ? { allowOver } : {}) },
        h,
      );

    const over = await weigh([{ lineId: appleLine, qty: '1700' }]);
    expect(over.statusCode).toBe(409);
    expect(JSON.parse(over.payload)).toMatchObject({ code: 'WEIGHT_OVER_LIMIT' });
    expect((await weigh([{ lineId: breadLine, qty: '1000' }])).statusCode).toBe(400);

    const ok = await weigh([{ lineId: appleLine, qty: '1600' }]);
    expect(ok.statusCode, ok.payload).toBe(200);
    expect(JSON.parse(ok.payload)).toMatchObject({
      order: {
        total: '2600000',
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        lines: expect.arrayContaining([
          expect.objectContaining({
            id: appleLine,
            qty: '1600',
            orderedQty: '1500',
            weighed: true,
            total: '1600000',
          }),
        ]),
      },
    });
    // Weighed again with the customer's yes: the ordered quantity stays the first one.
    const yes = await weigh([{ lineId: appleLine, qty: '1800' }], true);
    expect(JSON.parse(yes.payload)).toMatchObject({ order: { total: '2800000' } });
    const line = (
      JSON.parse(yes.payload) as { order: { lines: { id: string; orderedQty?: string }[] } }
    ).order.lines.find((l) => l.id === appleLine);
    expect(line?.orderedQty).toBe('1500');

    await call('POST', `/api/v1/admin/shop/orders/${o.id}/status`, { status: 'cancelled' }, h);
    expect((await weigh([{ lineId: appleLine, qty: '1500' }])).statusCode).toBe(409);
  });
  it('licensed goods: off online by default, then only with a permit in force; courier checks age', async () => {
    const h = await auth('kab_a@guzar.uz');
    const rulesUrl = `/api/v1/admin/products/${productA}/sale-rules`;
    const rules = {
      minAge: 18,
      prescriptionRequired: false,
      onlineSaleAllowed: true,
      deliveryAllowed: true,
      qtyStep: null,
      minQty: null,
      approxWeight: false,
      markingRequired: false,
      licenceKind: 'alcohol',
    };
    expect((await call('PUT', rulesUrl, rules, h)).statusCode).toBe(200);
    const listed = async () =>
      (
        JSON.parse((await call('GET', '/api/v1/public/shops/non-uyi')).payload) as {
          products: { id: string; deliveryAllowed?: boolean }[];
        }
      ).products.find((p) => p.id === productA);
    const place = (extra: Record<string, unknown> = {}) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/public/shops/non-uyi/orders',
        payload: order([{ productId: productA, qty: '1000' }], { ageConfirmed: true, ...extra }),
        remoteAddress: '10.20.30.77',
      });
    const codeOf = async (extra: Record<string, unknown> = {}) => {
      const r = await place(extra);
      return [r.statusCode, (JSON.parse(r.payload) as { code?: string }).code];
    };

    // Nothing allowed by the platform yet: the kassa still sells it, the window does not.
    expect(await listed()).toBeUndefined();
    expect(await codeOf()).toEqual([400, 'LICENCE_REQUIRED']);

    // The platform allows alcohol online for this merchant (not delivery); a permit is required.
    const platformSet = async (key: string, value: unknown) =>
      adminConn.pool.query(
        `INSERT INTO platform_settings (id, created_at_ms, updated_at_ms, key, scope_kind, scope_id,
                value_json, effective_from_ms, changed_by, changed_by_name)
         VALUES ($1, $2, $2, $3, 'organization', $4, $5, $2, 'test', 'test')`,
        [idGen.nextId(), String(nowMs - 1n), key, orgA, JSON.stringify(value)],
      );
    await platformSet('licence.online_kinds', ['alcohol']);
    expect(await listed()).toBeUndefined();
    const permits = async () =>
      JSON.parse((await call('GET', '/api/v1/admin/permits', undefined, h)).payload) as {
        permits: { id: string; state: string }[];
        onlineKinds: string[];
        permitRequired: boolean;
        productKinds: { kind: string; products: number; sellableOnline: boolean }[];
      };
    expect(await permits()).toMatchObject({
      permits: [],
      onlineKinds: ['alcohol'],
      permitRequired: true,
      productKinds: [{ kind: 'alcohol', products: 1, sellableOnline: false }],
    });

    const day = 86_400_000n;
    const permit = {
      kind: 'alcohol',
      number: 'AL-0001',
      issuedBy: 'Hokimiyat',
      validFromMs: String(nowMs - day),
      validUntilMs: String(nowMs + 10n * day),
    };
    expect(
      (await call('PUT', '/api/v1/admin/permits', { ...permit, kind: 'Aroq!' }, h)).statusCode,
    ).toBe(400);
    expect(
      (
        await call(
          'PUT',
          '/api/v1/admin/permits',
          { ...permit, validUntilMs: String(nowMs - day) },
          h,
        )
      ).statusCode,
    ).toBe(400);
    expect((await call('PUT', '/api/v1/admin/permits', permit, h)).statusCode).toBe(200);
    const withPermit = await permits();
    expect(withPermit.permits[0]?.state).toBe('expiring'); // 10 days left, warning from 30
    expect(withPermit.productKinds[0]?.sellableOnline).toBe(true);

    expect(await listed()).toMatchObject({ deliveryAllowed: false });
    expect(await codeOf({ fulfilment: 'delivery', address: 'Chilonzor 5-uy' })).toEqual([
      400,
      'DELIVERY_NOT_ALLOWED',
    ]);
    const ok = await place();
    expect(ok.statusCode, ok.payload).toBe(201);
    const placed = (JSON.parse(ok.payload) as { order: { id: string; minAge: number | null } })
      .order;
    expect(placed.minAge).toBe(18);

    // The merchant wants couriers to check a document for 18+ goods.
    expect(
      (
        await call(
          'PUT',
          '/api/v1/admin/settings/shop.age.courier_check_required',
          { value: true },
          h,
        )
      ).statusCode,
    ).toBe(200);
    const given = await call(
      'POST',
      `/api/v1/admin/shop/orders/${placed.id}/courier`,
      { courier: { name: 'Sardor' } },
      h,
    );
    expect(given.statusCode, given.payload).toBe(200);
    const path = (JSON.parse(given.payload) as { courierPath: string }).courierPath;
    const [, slug, rest] = /^\/kuryer\/([^/]+)\/(.+)$/.exec(path) ?? [];
    const courier = await call('GET', `/api/v1/public/shops/${slug}/courier/${rest}`);
    expect(JSON.parse(courier.payload)).toMatchObject({ ageCheckRequired: true });

    // A revoked (or expired) permit takes the goods off the window again.
    const id = withPermit.permits[0]?.id ?? '';
    expect(
      (await call('PUT', '/api/v1/admin/permits', { ...permit, id, isRevoked: true }, h))
        .statusCode,
    ).toBe(200);
    expect(await listed()).toBeUndefined();
    expect((await permits()).permits[0]?.state).toBe('revoked');
  });
  it('online B2B: a buyer link shows wholesale prices and takes orders on credit within the limit', async () => {
    const h = await auth('kab_a@guzar.uz');
    const plain = {
      minAge: null,
      prescriptionRequired: false,
      onlineSaleAllowed: true,
      deliveryAllowed: true,
      qtyStep: null,
      minQty: null,
      approxWeight: false,
      markingRequired: false,
      licenceKind: null,
    };
    expect(
      (await call('PUT', `/api/v1/admin/products/${productA}/sale-rules`, plain, h)).statusCode,
    ).toBe(200);
    // The kassa's customer (credit limit 30 000 so'm, 10 000 owed) and a wholesale tier arrive by sync.
    const customer = idGen.nextId();
    const store = await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      const st = await c.query<{ id: string }>(
        'SELECT id FROM cloud_stores WHERE organization_id = $1 ORDER BY created_at_ms LIMIT 1',
        [orgA],
      );
      await c.query(
        `INSERT INTO customers (id, organization_id, device_id, hlc, created_at_ms, updated_at_ms,
                full_name, name_search, phone_normalized, phone_digits, credit_limit, is_active)
         VALUES ($1, $2, $1, repeat('0', 58), $3, $3, 'Baraka market', 'baraka market', '+998901112299',
                 '998901112299', 3000000, TRUE)`,
        [customer, orgA, String(nowMs)],
      );
      await c.query(
        `INSERT INTO product_price_tiers (id, organization_id, device_id, hlc, created_at_ms,
                updated_at_ms, product_id, min_qty, unit_price)
         VALUES ($1, $2, $1, repeat('0', 58), $3, $3, $4, 5000, 800000)`,
        [idGen.nextId(), orgA, String(nowMs), productA],
      );
      return st.rows[0].id;
    });
    const ledger = (amount: string, dueAtMs: string | null, type = 'opening_balance') =>
      withPgTenantContext(adminConn.pool, orgA, async (_tx, c) =>
        c.query(
          `INSERT INTO customer_ledger (id, organization_id, store_id, device_id, hlc, created_at_ms,
                  customer_id, entry_type, amount_delta, source_type, source_id, due_at_ms,
                  created_by_user_id, reason)
           VALUES ($1, $2, $3, $1, repeat('0', 58), $4, $5, $6, $7, $6, $1, $8, $9, 'test')`,
          [idGen.nextId(), orgA, store, String(nowMs), customer, type, amount, dueAtMs, hubOwnerA],
        ),
      );
    await ledger('1000000', null);

    const save = (body: Record<string, unknown>) =>
      call('PUT', '/api/v1/admin/b2b/buyers', body, h);
    const buyerBody = {
      customerId: customer,
      companyName: 'Baraka MChJ',
      tin: '301234567',
      discountBp: 1000,
      creditAllowed: true,
      isActive: true,
    };
    expect((await save({ ...buyerBody, customerId: idGen.nextId() })).statusCode).toBe(404);
    const made = await save(buyerBody);
    expect(made.statusCode, made.payload).toBe(200);
    const saved = JSON.parse(made.payload) as {
      buyer: { id: string; debt: string; creditLeft: string };
      link: string;
    };
    expect(saved.buyer).toMatchObject({ debt: '1000000', creditLeft: '2000000' });
    expect(saved.link).toMatch(/^\/s\/non-uyi\?b2b=.{30,}$/);
    const token = saved.link.split('b2b=')[1] ?? '';
    const b2bHeader = { 'x-guzar-b2b': token };

    type Pub = {
      shop: {
        paymentMethods?: string[];
        b2b?: { creditLeft: string; creditAllowed: boolean; overdue: boolean };
      };
      products: {
        id: string;
        price: string;
        wholesaleTiers?: { minQty: string; price: string }[];
      }[];
    };
    const view = async (headers?: Record<string, string>) => {
      const r = await call('GET', '/api/v1/public/shops/non-uyi', undefined, headers);
      return { body: JSON.parse(r.payload) as Pub, cache: r.headers['cache-control'] };
    };
    // B2B off (the default): the link does nothing yet.
    expect((await view(b2bHeader)).body.shop.b2b).toBeUndefined();
    expect(
      (await call('PUT', '/api/v1/admin/settings/b2b.enabled', { value: true }, h)).statusCode,
    ).toBe(200);

    const retail = await view();
    expect(retail.body.shop.b2b).toBeUndefined();
    const retailA = retail.body.products.find((p) => p.id === productA);
    expect(retailA?.price).toBe('1000000');
    expect(retailA?.wholesaleTiers).toBeUndefined();

    const b2b = await view(b2bHeader);
    expect(b2b.cache).toBe('private, no-store');
    expect(b2b.body.shop.b2b).toMatchObject({ creditLeft: '2000000', creditAllowed: true });
    expect(b2b.body.shop.paymentMethods).toContain('credit');
    expect(b2b.body.products.find((p) => p.id === productA)).toMatchObject({
      price: '900000',
      wholesaleTiers: [{ minQty: '5000', price: '720000' }],
    });

    const place = (
      qty: string,
      paymentMethod: string,
      headers: Record<string, string> = b2bHeader,
    ) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/public/shops/non-uyi/orders',
        payload: order([{ productId: productA, qty }], { paymentMethod }),
        headers,
        remoteAddress: '10.20.30.88',
      });
    const onCredit = await place('2000', 'credit');
    expect(onCredit.statusCode, onCredit.payload).toBe(201);
    expect(JSON.parse(onCredit.payload)).toMatchObject({
      order: { total: '1800000', paymentMethod: 'credit', b2bCompany: 'Baraka MChJ' },
    });
    const over = await place('1000', 'credit'); // 900 000 does not fit the 200 000 left
    expect(over.statusCode).toBe(409);
    expect(JSON.parse(over.payload)).toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED' });
    const cash = (retail.body.shop.paymentMethods ?? ['cash'])[0] ?? 'cash';
    const bulk = await place('5000', cash); // the tier and the discount: 720 000 each
    expect(JSON.parse(bulk.payload)).toMatchObject({ order: { total: '3600000' } });
    expect((await place('1000', 'credit', {})).statusCode).toBe(400); // a retail shopper

    // Debt past its due date stops credit (setting on by default).
    await ledger('500000', String(nowMs - 86_400_000n), 'adjustment');
    expect((await view(b2bHeader)).body.shop.b2b).toMatchObject({
      overdue: true,
      creditAllowed: false,
    });
    const list = JSON.parse(
      (await call('GET', '/api/v1/admin/b2b/buyers', undefined, h)).payload,
    ) as {
      buyers: { overdue: string; openOrders: string }[];
    };
    expect(list.buyers[0]).toMatchObject({ overdue: '500000', openOrders: '1800000' });

    // A new link replaces the old one.
    const renewed = JSON.parse(
      (await save({ ...buyerBody, id: saved.buyer.id, newLink: true })).payload,
    ) as { link: string };
    expect(renewed.link).not.toBe(saved.link);
    expect((await view(b2bHeader)).body.shop.b2b).toBeUndefined();
  });
});
