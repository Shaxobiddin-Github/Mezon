import {
  CloudAuthStore,
  CloudEventWriter,
  CloudSyncPushStore,
  CloudTenantStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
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

describePg('@mezon/cloud - T2.7b cabinet writes (price) through the event writer', () => {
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
  const setPrice = async (login: string, id: string, body: Record<string, unknown>) =>
    server.inject({
      method: 'POST',
      url: `/api/v1/admin/products/${id}/price`,
      headers: { authorization: `Bearer ${await token(login)}` },
      payload: body,
    });
  const q = async <T extends Record<string, unknown>>(sql: string, args: unknown[]) =>
    (await adminConn.pool.query<T>(sql, args)).rows;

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
          payload: productPayload(orgA, productA, 'Non'),
        },
        {
          entity: 'products',
          entityId: variantProduct,
          type: 'product.created',
          payload: productPayload(orgA, variantProduct, 'Futbolka', true),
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
    });
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('owner changes a price: product, price history (who) and the organization stream all agree', async () => {
    const res = await setPrice('kab_a@guzar.uz', productA, {
      newPrice: '1250000',
      reason: 'Yangi narx',
    });
    expect(res.statusCode, res.payload).toBe(200);
    expect(JSON.parse(res.payload)).toMatchObject({ changed: true, oldPrice: '1000000' });

    const [p] = await q<{ sale_price: string }>(
      'SELECT sale_price::text AS sale_price FROM products WHERE id = $1',
      [productA],
    );
    expect(p.sale_price).toBe('1250000');
    const pc = await q<{ changed_by_user_id: string; old_price: string; new_price: string }>(
      `SELECT changed_by_user_id, old_price::text AS old_price, new_price::text AS new_price
         FROM price_changes WHERE product_id = $1`,
      [productA],
    );
    expect(pc).toEqual([
      { changed_by_user_id: ownerA, old_price: '1000000', new_price: '1250000' },
    ]);
    // The cabinet login got an attribution user that can never work at a kassa.
    const [u] = await q<{ username: string; is_active: boolean; full_name: string }>(
      'SELECT username, is_active, full_name FROM users WHERE id = $1',
      [ownerA],
    );
    expect(u).toMatchObject({ is_active: false, full_name: 'Kabinet: kab_a' });
    expect(u.username).toMatch(/^kabinet-/);
    // Every change is an event of the organization stream (hubs pull it like any store).
    const ev = await q<{ entity: string; store_id: string }>(
      `SELECT entity, store_id FROM cloud_sync_events
        WHERE organization_id = $1 AND entity IN ('users', 'products', 'price_changes')
          AND created_at_ms = $2 ORDER BY position`,
      [orgA, String(nowMs)],
    );
    expect(ev.slice(-3)).toEqual([
      { entity: 'users', store_id: orgA },
      { entity: 'products', store_id: orgA },
      { entity: 'price_changes', store_id: orgA },
    ]);

    const hist = await server.inject({
      method: 'GET',
      url: `/api/v1/admin/products/${productA}/price-changes`,
      headers: { authorization: `Bearer ${await token('kab_a@guzar.uz')}` },
    });
    expect(JSON.parse(hist.payload)).toMatchObject({
      changes: [
        {
          oldPrice: '1000000',
          newPrice: '1250000',
          changedByName: 'Kabinet: kab_a',
          reason: 'Yangi narx',
        },
      ],
    });
  });

  it('the same price again changes nothing; a second change reuses the attribution user', async () => {
    const same = await setPrice('kab_a@guzar.uz', productA, { newPrice: '1250000' });
    expect(JSON.parse(same.payload)).toMatchObject({ changed: false });
    expect((await setPrice('kab_a@guzar.uz', productA, { newPrice: '1300000' })).statusCode).toBe(
      200,
    );
    const n = await q<{ n: string }>(
      'SELECT count(*)::text AS n FROM price_changes WHERE product_id = $1',
      [productA],
    );
    expect(n[0].n).toBe('2');
    const users = await q<{ n: string }>(
      `SELECT count(*)::text AS n FROM users WHERE organization_id = $1 AND username LIKE 'kabinet-%'`,
      [orgA],
    );
    expect(users[0].n).toBe('1');
    // ...and it was written once: no repeated user events overwrite it on every change.
    const userEvents = await q<{ n: string }>(
      `SELECT count(*)::text AS n FROM cloud_sync_events WHERE entity = 'users' AND entity_id = $1`,
      [ownerA],
    );
    expect(userEvents[0].n).toBe('1');
  });

  it('a cabinet login linked to a hub user changes prices as that user', async () => {
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      await c.query('UPDATE cloud_users SET hub_user_id = $1 WHERE id = $2', [hubOwnerA, managerA]);
    });
    expect((await setPrice('kab_mgr@guzar.uz', productA, { newPrice: '1400000' })).statusCode).toBe(
      200,
    );
    const [last] = await q<{ changed_by_user_id: string }>(
      `SELECT changed_by_user_id FROM price_changes WHERE product_id = $1
        ORDER BY created_at_ms DESC, id DESC LIMIT 1`,
      [productA],
    );
    expect(last.changed_by_user_id).toBe(hubOwnerA);
    const [noRow] = await q<{ n: string }>('SELECT count(*)::text AS n FROM users WHERE id = $1', [
      managerA,
    ]);
    expect(noRow.n).toBe('0');
  });

  it('refused: another organization, bad price, a product with variants, a blocked manager', async () => {
    expect((await setPrice('kab_a@guzar.uz', productB, { newPrice: '1' })).statusCode).toBe(404);
    for (const bad of [
      { newPrice: '-1' },
      { newPrice: '1.5' },
      { newPrice: '' },
      { price: '1' },
      { newPrice: '1000000000001' },
    ]) {
      expect((await setPrice('kab_a@guzar.uz', productA, bad)).statusCode).toBe(400);
    }
    expect((await setPrice('kab_a@guzar.uz', variantProduct, { newPrice: '5' })).statusCode).toBe(
      400,
    );
    // The access token is still valid, but the manager is blocked now: the write is refused.
    const mgrToken = await token('kab_mgr@guzar.uz');
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      await c.query(`UPDATE cloud_users SET status = 'blocked' WHERE id = $1`, [managerA]);
    });
    const blocked = await server.inject({
      method: 'POST',
      url: `/api/v1/admin/products/${productA}/price`,
      headers: { authorization: `Bearer ${mgrToken}` },
      payload: { newPrice: '1' },
    });
    expect(blocked.statusCode).toBe(403);
    const [p] = await q<{ sale_price: string }>(
      'SELECT sale_price::text AS sale_price FROM products WHERE id = $1',
      [productA],
    );
    expect(p.sale_price).toBe('1400000');
    // Org B's product is untouched.
    const [pb] = await q<{ sale_price: string }>(
      'SELECT sale_price::text AS sale_price FROM products WHERE id = $1',
      [productB],
    );
    expect(pb.sale_price).toBe('1000000');
  });

  it('C29: product photo from the cabinet: one live row, a sync event for the kassas, checked', async () => {
    // its own address, so this login does not count against the shared login rate limit
    const login = await server.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      remoteAddress: '10.29.0.1',
      payload: { login: 'kab_a@guzar.uz', password },
    });
    expect(login.statusCode, login.payload).toBe(200);
    const auth = {
      authorization: `Bearer ${(JSON.parse(login.payload) as { accessToken: string }).accessToken}`,
    };
    const jpeg = (fill: number) =>
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...new Array<number>(28).fill(fill)]).toString('base64');
    const put = (id: string, body: Record<string, unknown>) =>
      server.inject({
        method: 'PUT',
        url: `/api/v1/admin/products/${id}/image`,
        headers: auth,
        payload: body,
      });
    const images = async () =>
      (
        JSON.parse(
          (
            await server.inject({
              method: 'GET',
              url: `/api/v1/admin/products/images?ids=${productA},${productB}`,
              headers: auth,
            })
          ).payload,
        ) as { images: { productId: string; dataBase64: string }[] }
      ).images;

    const first = await put(productA, { mime: 'image/jpeg', dataBase64: jpeg(1) });
    expect(first.statusCode, first.payload).toBe(200);
    expect(await images()).toEqual([
      { productId: productA, mime: 'image/jpeg', dataBase64: jpeg(1) },
    ]);
    expect((await put(productA, { mime: 'image/jpeg', dataBase64: jpeg(2) })).statusCode).toBe(200);
    const rows = await q<{ id: string; byte_size: number; deleted_at_ms: string | null }>(
      'SELECT id, byte_size, deleted_at_ms::text AS deleted_at_ms FROM product_images WHERE product_id = $1',
      [productA],
    );
    expect(rows).toHaveLength(1); // replaced, not added
    expect(rows[0]).toMatchObject({ byte_size: 32, deleted_at_ms: null });
    const ev = await q<{ type: string }>(
      `SELECT type FROM cloud_sync_events WHERE entity = 'product_images' AND entity_id = $1
        ORDER BY position`,
      [rows[0].id],
    );
    expect(ev.map((e) => e.type)).toEqual(['product_image.created', 'product_image.updated']);

    // refused: not an image, another organization's product
    const fake = Buffer.from('<svg onload=alert(1)>xxxxxxxxxxxxxxxx').toString('base64');
    expect((await put(productA, { mime: 'image/jpeg', dataBase64: fake })).statusCode).toBe(400);
    expect((await put(productB, { mime: 'image/jpeg', dataBase64: jpeg(3) })).statusCode).toBe(404);

    const del = await server.inject({
      method: 'DELETE',
      url: `/api/v1/admin/products/${productA}/image`,
      headers: auth,
    });
    expect(del.statusCode, del.payload).toBe(200);
    expect(await images()).toEqual([]);
  });

  it('devices: list without the cloud virtual device; only the owner revokes; another org cannot', async () => {
    const kassa = idGen.nextId();
    const storeRow = await q<{ id: string }>(
      'SELECT id FROM cloud_stores WHERE organization_id = $1 LIMIT 1',
      [orgA],
    );
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      await c.query(
        `INSERT INTO cloud_devices (id, organization_id, store_id, device_id, name, platform, app_version, status, last_seen_at_ms, created_at_ms, updated_at_ms)
         VALUES ($1, $2, $3, $4, 'Kassa 1', 'windows', '1.0.0', 'active', $5, $5, $5)`,
        [kassa, orgA, storeRow[0].id, idGen.nextId(), String(nowMs)],
      );
    });
    const auth = async (login: string) => ({
      authorization: `Bearer ${await token(login)}`,
    });
    const list = await server.inject({
      method: 'GET',
      url: '/api/v1/admin/devices',
      headers: await auth('kab_a@guzar.uz'),
    });
    const devices = (JSON.parse(list.payload) as { devices: { id: string; status: string }[] })
      .devices;
    expect(devices.map((d) => d.id)).toEqual([kassa]); // the 'system' device is not listed
    const system = await q<{ id: string }>(
      `SELECT id FROM cloud_devices WHERE organization_id = $1 AND status = 'system'`,
      [orgA],
    );
    expect(system).toHaveLength(1);
    const revoke = async (login: string, id: string) =>
      server.inject({
        method: 'POST',
        url: `/api/v1/admin/devices/${id}/revoke`,
        headers: await auth(login),
      });
    expect((await revoke('kab_a@guzar.uz', system[0].id)).statusCode).toBe(404);
    expect((await revoke('kab_b@guzar.uz', kassa)).statusCode).toBe(404);
    // S-C4: an ACTIVE manager of the same organization is refused by the role check (not by a
    // blocked account): the earlier test blocked kab_mgr, so it is reactivated here first.
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      await c.query(`UPDATE cloud_users SET status = 'active' WHERE id = $1`, [managerA]);
    });
    const mgrList = await server.inject({
      method: 'GET',
      url: '/api/v1/admin/devices',
      headers: await auth('kab_mgr@guzar.uz'),
    });
    expect(mgrList.statusCode).toBe(200); // the manager is a valid, active cabinet actor
    expect((await revoke('kab_mgr@guzar.uz', kassa)).statusCode).toBe(403);
    const [stillActive] = await q<{ status: string }>(
      'SELECT status FROM cloud_devices WHERE id = $1',
      [kassa],
    );
    expect(stillActive.status).toBe('active');
    expect((await revoke('kab_a@guzar.uz', kassa)).statusCode).toBe(200);
    const [after] = await q<{ status: string }>('SELECT status FROM cloud_devices WHERE id = $1', [
      kassa,
    ]);
    expect(after.status).toBe('revoked');
    const [sys] = await q<{ status: string }>('SELECT status FROM cloud_devices WHERE id = $1', [
      system[0].id,
    ]);
    expect(sys.status).toBe('system');
  });

  it('staff: synced kassa users without cabinet attribution rows', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/api/v1/admin/staff',
      headers: { authorization: `Bearer ${await token('kab_a@guzar.uz')}` },
    });
    const staff = (JSON.parse(res.payload) as { staff: { username: string; isActive: boolean }[] })
      .staff;
    expect(staff.map((u) => u.username)).toEqual(['ega_hub']);
  });
  it('a business without a kassa keeps its catalog in the cabinet: add, edit, delete', async () => {
    // Tokens are signed directly: the earlier tests used up the login rate limit of this minute.
    const jwt = new CloudJwtService('cabinet-test-jwt-secret-at-least-32-chars');
    const headers = {
      authorization: `Bearer ${await jwt.signAccessToken({ sub: ownerA, org: orgA, role: 'owner', name: 'kab_a' })}`,
    };
    const create = (payload: Record<string, unknown>) =>
      server.inject({ method: 'POST', url: '/api/v1/admin/products', headers, payload });

    const res = await create({
      name: '  Osh   (katta) ',
      unit: 'dona',
      price: '4500000',
      categoryName: 'Taomlar',
      barcodes: ['4006381333931'],
    });
    expect(res.statusCode, res.payload).toBe(201);
    const { productId } = JSON.parse(res.payload) as { productId: string };
    const [row] = await q<{
      name: string;
      sale_price: string;
      unlimited: boolean;
      category_id: string;
      vat_rate_bp: number;
    }>(
      `SELECT name, sale_price::text AS sale_price, unlimited, category_id, vat_rate_bp
         FROM products WHERE id = $1`,
      [productId],
    );
    // Without a kassa stock is not counted by default; tax fields stay empty for the catalog's tax
    // editor to fill.
    expect(row).toMatchObject({
      name: 'Osh (katta)',
      sale_price: '4500000',
      unlimited: true,
      vat_rate_bp: 0,
    });
    const [cat] = await q<{ name: string }>('SELECT name FROM categories WHERE id = $1', [
      row.category_id,
    ]);
    expect(cat.name).toBe('Taomlar');
    const bc = await q<{ barcode: string }>(
      'SELECT barcode FROM product_barcodes WHERE product_id = $1 AND deleted_at_ms IS NULL',
      [productId],
    );
    expect(bc).toEqual([{ barcode: '4006381333931' }]);
    const pc = await q<{ old_price: string | null; reason: string }>(
      'SELECT old_price::text AS old_price, reason FROM price_changes WHERE product_id = $1',
      [productId],
    );
    expect(pc).toEqual([{ old_price: null, reason: 'initial_price' }]);
    // Everything went into the organization stream, so a kassa connected later pulls it.
    const ev = await q<{ entity: string }>(
      `SELECT DISTINCT entity FROM cloud_sync_events
        WHERE organization_id = $1 AND store_id = $1 AND entity_id = ANY($2::uuid[])`,
      [orgA, [productId, row.category_id]],
    );
    expect(ev.map((e) => e.entity).sort()).toEqual(['categories', 'products']);

    // The same category name is reused, a taken barcode or bad unit is refused.
    const second = await create({
      name: 'Somsa',
      unit: 'dona',
      price: '800000',
      categoryName: 'taomlar',
    });
    expect(second.statusCode, second.payload).toBe(201);
    const secondId = (JSON.parse(second.payload) as { productId: string }).productId;
    const [secondRow] = await q<{ category_id: string }>(
      'SELECT category_id FROM products WHERE id = $1',
      [secondId],
    );
    expect(secondRow.category_id).toBe(row.category_id);
    const dup = await create({
      name: 'Boshqa',
      unit: 'dona',
      price: '1',
      barcodes: ['4006381333931'],
    });
    expect(dup.statusCode).toBe(409);
    expect((await create({ name: 'X', unit: 'quti', price: '1' })).statusCode).toBe(400);
    expect((await create({ name: ' ', unit: 'dona', price: '1' })).statusCode).toBe(400);

    // Edit: name, stock counting and price at once; the price change is in the history.
    const edit = await server.inject({
      method: 'PATCH',
      url: `/api/v1/admin/products/${productId}`,
      headers,
      payload: { name: 'Osh', unlimited: false, price: '5000000' },
    });
    expect(edit.statusCode, edit.payload).toBe(200);
    expect(JSON.parse(edit.payload)).toMatchObject({ changed: true });
    const [edited] = await q<{
      name: string;
      unlimited: boolean;
      sale_price: string;
      category_id: string;
    }>(
      'SELECT name, unlimited, sale_price::text AS sale_price, category_id FROM products WHERE id = $1',
      [productId],
    );
    expect(edited).toEqual({
      name: 'Osh',
      unlimited: false,
      sale_price: '5000000',
      category_id: row.category_id,
    });
    const hist = await q<{ old_price: string }>(
      `SELECT old_price::text AS old_price FROM price_changes
        WHERE product_id = $1 AND old_price IS NOT NULL`,
      [productId],
    );
    expect(hist).toEqual([{ old_price: '4500000' }]);
    const same = await server.inject({
      method: 'PATCH',
      url: `/api/v1/admin/products/${productId}`,
      headers,
      payload: { name: 'Osh' },
    });
    expect(JSON.parse(same.payload)).toMatchObject({ changed: false });

    const details = await server.inject({
      method: 'GET',
      url: `/api/v1/admin/products/details?ids=${productId}`,
      headers,
    });
    expect(JSON.parse(details.payload)).toMatchObject({
      items: [
        { productId, categoryName: 'Taomlar', unlimited: false, barcodes: ['4006381333931'] },
      ],
    });
    const cats = await server.inject({ method: 'GET', url: '/api/v1/admin/categories', headers });
    expect(JSON.parse(cats.payload)).toMatchObject({ categories: [{ name: 'Taomlar' }] });

    // A token of another organization cannot touch it.
    const foreign = await server.inject({
      method: 'PATCH',
      url: `/api/v1/admin/products/${productId}`,
      headers: {
        authorization: `Bearer ${await jwt.signAccessToken({ sub: ownerA, org: orgB, role: 'owner', name: 'x' })}`,
      },
      payload: { name: 'Buzildi' },
    });
    expect([403, 404]).toContain(foreign.statusCode);
    const [stillOsh] = await q<{ name: string }>('SELECT name FROM products WHERE id = $1', [
      productId,
    ]);
    expect(stillOsh.name).toBe('Osh');

    // Delete tombstones the product and its barcode; the barcode is free again.
    const del = await server.inject({
      method: 'DELETE',
      url: `/api/v1/admin/products/${productId}`,
      headers,
    });
    expect(del.statusCode, del.payload).toBe(200);
    const [gone] = await q<{ deleted: boolean }>(
      'SELECT deleted_at_ms IS NOT NULL AS deleted FROM products WHERE id = $1',
      [productId],
    );
    expect(gone.deleted).toBe(true);
    const again = await create({
      name: 'Osh 2',
      unit: 'dona',
      price: '1',
      barcodes: ['4006381333931'],
    });
    expect(again.statusCode, again.payload).toBe(201);
    expect(
      (
        await server.inject({
          method: 'DELETE',
          url: `/api/v1/admin/products/${variantProduct}`,
          headers,
        })
      ).statusCode,
    ).toBe(400);
  });
});
