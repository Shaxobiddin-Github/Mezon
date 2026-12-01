import {
  CloudAuthStore,
  CloudTenantStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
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
const KASSA_URL = 'http://kassa-1:47822';
const KASSA_TOKEN = 'c'.repeat(48);
const PUBLIC = 'https://guzar.example.uz';

describe('C27 cloud kassa config', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    JWT_SECRET: 's'.repeat(40),
  };
  it('needs URL, token and organization together', () => {
    expect(loadCloudConfig(base).cloudKassaUrl).toBeUndefined();
    expect(() => loadCloudConfig({ ...base, CLOUD_KASSA_URL: KASSA_URL })).toThrow(/together/);
    expect(() =>
      loadCloudConfig({
        ...base,
        CLOUD_KASSA_URL: `${KASSA_URL}/x`,
        CLOUD_KASSA_TOKEN: KASSA_TOKEN,
        CLOUD_KASSA_ORG_ID: '01900000-0000-7000-8000-000000000001',
      }),
    ).toThrow(/CLOUD_KASSA_URL/);
    expect(() =>
      loadCloudConfig({
        ...base,
        CLOUD_KASSA_URL: KASSA_URL,
        CLOUD_KASSA_TOKEN: 'short',
        CLOUD_KASSA_ORG_ID: '01900000-0000-7000-8000-000000000001',
      }),
    ).toThrow(/CLOUD_KASSA_TOKEN/);
  });
});

describePg('@mezon/cloud - C27 cloud kassa from the cabinet', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  const idGen = new DeterministicUuidV7Generator();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const nowMs = unixMsFromBigInt(BigInt(Date.now()));
  const password = 'Kabinet2026!';

  /** A stand-in for the kassa container's control channel (the hub side has its own tests). */
  const kassa = {
    owner: null as { fullName: string; pin: string } | null,
    paired: false,
    calls: [] as { path: string; auth: string; body: unknown }[],
    down: false,
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  const fakeKassa = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    kassa.calls.push({ path: url.pathname, auth, body });
    if (kassa.down) throw new TypeError('fetch failed');
    if (url.origin !== KASSA_URL || auth !== `Bearer ${KASSA_TOKEN}`) return json(401, {});
    const b = body as { pin?: string; fullName?: string; cloudUrl?: string; code?: string };
    switch (url.pathname) {
      case '/control/status':
        return json(200, {
          publicOrigin: 'https://kassa1.example.uz',
          needsSetup: kassa.owner === null,
          cloudPaired: kassa.paired,
        });
      case '/control/setup':
        if (kassa.owner !== null) return json(409, { error: { code: 'SETUP_ALREADY_COMPLETED' } });
        kassa.owner = { fullName: b.fullName!, pin: b.pin! };
        return json(201, { owner: { username: 'owner' } });
      case '/control/cloud-pair': {
        if (b.pin !== kassa.owner?.pin)
          return json(401, { error: { code: 'AUTH_INVALID_CREDENTIALS' } });
        // The real kassa redeems the code at the cloud: do exactly that.
        expect(b.cloudUrl).toBe(PUBLIC);
        const r = await server.inject({
          method: 'POST',
          url: '/api/v1/devices/pair',
          payload: {
            code: b.code,
            deviceId: idGen.nextId(),
            platform: 'linux',
            appVersion: '1.0.0',
          },
        });
        if (r.statusCode !== 201) return json(502, { error: { code: 'CLOUD_PAIR_FAILED' } });
        kassa.paired = true;
        return json(200, { success: true, status: 'paired' });
      }
      case '/control/pairing-code':
        if (b.pin !== kassa.owner?.pin)
          return json(401, { error: { code: 'AUTH_INVALID_CREDENTIALS' } });
        return json(201, { code: 'K7M2-P9Q4', expiresAtMs: String(Date.now() + 600_000) });
      default:
        return json(404, {});
    }
  }) as typeof fetch;

  const token = async (login: string) => {
    const res = await server.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { login, password },
    });
    expect(res.statusCode, res.payload).toBe(200);
    return (JSON.parse(res.payload) as { accessToken: string }).accessToken;
  };
  const api = async (login: string, method: 'GET' | 'POST', url: string, payload?: object) =>
    server.inject({
      method,
      url,
      headers: { authorization: `Bearer ${await token(login)}` },
      ...(payload ? { payload } : {}),
    });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-cloudkassa-app-password-12345678';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    const hash = await argon2.hash(password);
    const tenants = new CloudTenantStore(adminConn.pool);
    for (const [org, login] of [
      [orgA, 'kk_a'],
      [orgB, 'kk_b'],
    ] as const) {
      await tenants.createOrganizationWithStoreAndOwner({
        organizationId: org,
        storeId: idGen.nextId(),
        ownerUserId: idGen.nextId(),
        loginIdentityId: idGen.nextId(),
        organizationName: `Org ${login}`,
        storeName: "Bosh do'kon",
        storeCode: 'main',
        ownerUsername: login,
        ownerLogin: `${login}@guzar.uz`,
        passwordHash: hash,
        nowMs,
      });
    }
    const secret = 'cloudkassa-test-jwt-secret-at-least-32-chars';
    server = await buildCloudServer({
      config: loadCloudConfig({
        NODE_ENV: 'test',
        PORT: '3000',
        HOST: '127.0.0.1',
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: secret,
        CORS_ORIGINS: 'http://localhost:5173',
        PUBLIC_BASE_URL: PUBLIC,
        CLOUD_KASSA_URL: KASSA_URL,
        CLOUD_KASSA_TOKEN: KASSA_TOKEN,
        CLOUD_KASSA_ORG_ID: orgA,
      }),
      conn: appConn,
      jwtService: new CloudJwtService(secret),
      authStore: new CloudAuthStore(appConn.pool),
      cloudKassaFetch: fakeKassa,
    });
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('another organization does not see or reach the kassa', async () => {
    const status = await api('kk_b@guzar.uz', 'GET', '/api/v1/admin/cloud-kassa');
    expect(status.json()).toEqual({ available: false });
    const before = kassa.calls.length;
    const setup = await api('kk_b@guzar.uz', 'POST', '/api/v1/admin/cloud-kassa/setup', {
      fullName: 'Begona',
      pin: '849201',
    });
    expect(setup.statusCode).toBe(404);
    expect(kassa.calls.length).toBe(before);
  });

  it('one click: owner created, kassa linked to the cabinet, phone code returned', async () => {
    const status = await api('kk_a@guzar.uz', 'GET', '/api/v1/admin/cloud-kassa');
    expect(status.json()).toEqual({
      available: true,
      reachable: true,
      domain: 'kassa1.example.uz',
      needsSetup: true,
      cabinetLinked: false,
    });

    const setup = await api('kk_a@guzar.uz', 'POST', '/api/v1/admin/cloud-kassa/setup', {
      fullName: 'Ali Valiyev',
      pin: '849201',
    });
    expect(setup.statusCode, setup.payload).toBe(200);
    expect(setup.json()).toMatchObject({
      cabinet: 'linked',
      code: 'K7M2-P9Q4',
      domain: 'kassa1.example.uz',
    });
    expect(kassa.owner).toEqual({ fullName: 'Ali Valiyev', pin: '849201' });
    for (const c of kassa.calls) expect(c.auth).toBe(`Bearer ${KASSA_TOKEN}`);

    // The kassa is now a device of the organization's store (visible under "Kassalar").
    const devices = await api('kk_a@guzar.uz', 'GET', '/api/v1/admin/devices');
    expect(devices.json<{ devices: { status: string }[] }>().devices).toHaveLength(1);

    expect((await api('kk_a@guzar.uz', 'GET', '/api/v1/admin/cloud-kassa')).json()).toMatchObject({
      needsSetup: false,
      cabinetLinked: true,
    });
  });

  it('setup cannot be repeated; a second cabinet link is refused for a store with a kassa', async () => {
    const again = await api('kk_a@guzar.uz', 'POST', '/api/v1/admin/cloud-kassa/setup', {
      fullName: 'Boshqa',
      pin: '582914',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: 'SETUP_ALREADY_COMPLETED' });
    expect(kassa.owner?.fullName).toBe('Ali Valiyev');

    const link = await api('kk_a@guzar.uz', 'POST', '/api/v1/admin/cloud-kassa/link-cabinet', {
      pin: '849201',
    });
    expect(link.json()).toEqual({ cabinet: 'store_has_kassa' });
  });

  it('a new phone code needs the kassa PIN', async () => {
    const wrong = await api('kk_a@guzar.uz', 'POST', '/api/v1/admin/cloud-kassa/phone-code', {
      pin: '000000',
    });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json()).toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS' });
    const ok = await api('kk_a@guzar.uz', 'POST', '/api/v1/admin/cloud-kassa/phone-code', {
      pin: '849201',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ code: 'K7M2-P9Q4', domain: 'kassa1.example.uz' });
  });

  it('a stopped kassa is reported, not hidden', async () => {
    kassa.down = true;
    try {
      expect((await api('kk_a@guzar.uz', 'GET', '/api/v1/admin/cloud-kassa')).json()).toEqual({
        available: true,
        reachable: false,
      });
      const code = await api('kk_a@guzar.uz', 'POST', '/api/v1/admin/cloud-kassa/phone-code', {
        pin: '849201',
      });
      expect(code.statusCode).toBe(502);
    } finally {
      kassa.down = false;
    }
  });
});
