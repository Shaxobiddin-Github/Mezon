import {
  CloudAuthStore,
  CloudTenantStore,
  PG_APP_ROLE_NAME,
  PG_PLATFORM_ROLE_NAME,
  createCloudPgPool,
  syncPgRolePassword,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import * as argon2 from '@node-rs/argon2';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildStaffWork } from './staff-work.js';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { runCloudMigrations } from '../cli/migrate.js';
import { runSuperadminCommand } from '../cli/superadmin.js';
import { loadCloudConfig } from '../config.js';
import { CloudJwtService } from '../jwt.js';
import { buildCloudServer } from '../server.js';
import {
  base32Decode,
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  totpCodeForStep,
  totpStepAt,
  verifyTotpCode,
} from './totp.js';

describe('@mezon/cloud - platform TOTP', () => {
  it('matches the RFC 6238 SHA-1 test vectors (6 digits)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).toString('ascii')).toBe('12345678901234567890');
    // RFC 6238 appendix B, last 6 digits of the 8-digit values.
    expect(totpCodeForStep(secret, totpStepAt(59_000))).toBe('287082');
    expect(totpCodeForStep(secret, totpStepAt(1_111_111_109_000))).toBe('081804');
    expect(totpCodeForStep(secret, totpStepAt(1_234_567_890_000))).toBe('005924');
    expect(totpCodeForStep(secret, totpStepAt(20_000_000_000_000))).toBe('353130');
  });

  it('accepts one step of clock drift and nothing else', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    const now = 1_795_000_000_000;
    const step = totpStepAt(now);
    expect(verifyTotpCode(secret, totpCodeForStep(secret, step), now)).toBe(step);
    expect(verifyTotpCode(secret, totpCodeForStep(secret, step - 1n), now)).toBe(step - 1n);
    expect(verifyTotpCode(secret, totpCodeForStep(secret, step + 1n), now)).toBe(step + 1n);
    expect(verifyTotpCode(secret, totpCodeForStep(secret, step + 5n), now)).toBeNull();
    expect(verifyTotpCode(secret, '12345', now)).toBeNull();
    expect(verifyTotpCode(secret, 'abcdef', now)).toBeNull();
  });

  it('the stored secret opens only with the same platform secret', () => {
    const key = 'platform-secret-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const env = encryptTotpSecret('GEZDGNBVGY3TQOJQ', key);
    expect(env).not.toContain('GEZDGNBVGY3TQOJQ');
    expect(decryptTotpSecret(env, key)).toBe('GEZDGNBVGY3TQOJQ');
    expect(() => decryptTotpSecret(env, `${key}x`)).toThrow();
  });
});

describe('@mezon/cloud - staff work report', () => {
  const HOUR = 3_600_000;
  const person = {
    id: 'a',
    login: 'operator',
    name: 'Operator',
    role: 'support',
    status: 'active',
  };
  const shift = (over: Record<string, unknown>) =>
    ({
      id: 's1',
      adminId: 'a',
      startedAtMs: 0n,
      endedAtMs: BigInt(8 * HOUR),
      endedBy: 'self',
      breakStartedAtMs: null,
      breakTotalMs: BigInt(HOUR),
      breakCount: 1,
      lastActivityAtMs: BigInt(8 * HOUR),
      idleMarks: 2,
      idleTotalMs: BigInt(HOUR / 2),
      ...over,
    }) as never;

  it('counts hours without breaks, work without sign-ins, and the pace per hour', () => {
    const report = buildStaffWork({
      people: [person, { ...person, id: 'b', login: 'idle' }],
      shifts: [shift({})],
      actions: [
        { adminId: 'a', action: 'support.note', count: 30 },
        { adminId: 'a', action: 'user.block', count: 4 },
        { adminId: 'a', action: 'device.unblock', count: 1 },
        { adminId: 'a', action: 'auth.login', count: 9 },
        { adminId: 'a', action: 'shift.start', count: 1 },
      ] as never,
      nowMs: 9 * HOUR,
      longShiftMs: 12 * HOUR,
      actionsPerHourLimit: 4,
    });
    const [row, nobody] = report.staff;
    expect(row).toMatchObject({
      shifts: 1,
      workedMs: 7 * HOUR,
      breakMs: HOUR,
      idleMarks: 2,
      actions: 35,
      supportNotes: 30,
      userHelp: 5,
      actionsPerHour: 5,
      overloaded: true,
      onShift: false,
    });
    expect(nobody).toMatchObject({ shifts: 0, workedMs: 0, actions: 0, actionsPerHour: null });
  });

  it('an open shift runs up to now, a running break is not work, a forgotten shift is marked', () => {
    const report = buildStaffWork({
      people: [person],
      shifts: [
        shift({
          endedAtMs: null,
          endedBy: null,
          breakStartedAtMs: BigInt(12 * HOUR),
          breakTotalMs: 0n,
        }),
      ],
      actions: [],
      nowMs: 13 * HOUR,
      longShiftMs: 12 * HOUR,
      actionsPerHourLimit: 12,
    });
    expect(report.shifts[0]).toMatchObject({ workedMs: 12 * HOUR, breakMs: HOUR, long: true });
    expect(report.staff[0]).toMatchObject({ onShift: true, onBreak: true });
  });
});

const describePg = shouldRunPgTests() ? describe : describe.skip;

describePg('@mezon/cloud - platform superadmin panel', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let platformConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let serverWithoutPlatform: FastifyInstance;
  const idGen = new DeterministicUuidV7Generator();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const ownerA = idGen.nextId();
  const ownerB = idGen.nextId();
  let nowMs: UnixMs = unixMsFromBigInt(1_795_000_000_000n);
  /** Each sign-in needs a fresh TOTP step (a code is accepted once). */
  const tick = (ms = 31_000) => {
    nowMs = unixMsFromBigInt(BigInt(nowMs) + BigInt(ms));
  };
  const ownerPassword = 'Kabinet2026!';
  const jwtSecret = 'cabinet-test-jwt-secret-at-least-32-chars';
  const platformSecret = 'platform-test-jwt-secret-at-least-32-chars';
  const adminPassword = 'Superadmin-test-password-1';
  const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const code = () => totpCodeForStep(totpSecret, totpStepAt(nowMs));

  // The sign-in limit is per client address (10 a minute): every attempt comes from a new one.
  let addressCounter = 0;
  const platformLogin = (body: Record<string, unknown>) => {
    addressCounter += 1;
    return server.inject({
      method: 'POST',
      url: '/api/v1/platform/auth/login',
      payload: body,
      remoteAddress: `10.1.${String(Math.floor(addressCounter / 250))}.${String(addressCounter % 250)}`,
    });
  };
  const platformToken = async (): Promise<string> => {
    tick();
    const res = await platformLogin({ login: 'root', password: adminPassword, code: code() });
    expect(res.statusCode, res.payload).toBe(200);
    return (JSON.parse(res.payload) as { accessToken: string }).accessToken;
  };
  const cabinetLogin = (login: string, password: string) =>
    server.inject({
      method: 'POST',
      url: '/api/v1/admin/auth/login',
      payload: { login, password },
    });
  const call = async (
    method: 'GET' | 'POST',
    url: string,
    token: string,
    payload?: Record<string, unknown>,
  ) =>
    server.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });
  const json = <T>(res: { payload: string }) => JSON.parse(res.payload) as T;
  const q = async <T extends Record<string, unknown>>(sql: string, args: unknown[] = []) =>
    (await adminConn.pool.query<T>(sql, args)).rows;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-platform-app-password-123456789';
    const platformPw = 'test-platform-role-password-123456789';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    // The deploy's migration step: migrations, then role passwords are made equal to the environment.
    await runCloudMigrations(container.getConnectionUri(), {
      MEZON_APP_DB_PASSWORD: appPw,
      MEZON_PLATFORM_DB_PASSWORD: platformPw,
    });
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    const platformUri = new URL(container.getConnectionUri());
    platformUri.username = PG_PLATFORM_ROLE_NAME;
    platformUri.password = platformPw;
    platformConn = createCloudPgPool({ connectionString: platformUri.toString() });

    const hash = await argon2.hash(ownerPassword);
    const tenants = new CloudTenantStore(adminConn.pool);
    for (const [org, owner, login] of [
      [orgA, ownerA, 'plat_a'],
      [orgB, ownerB, 'plat_b'],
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

    await runSuperadminCommand(
      'create',
      { login: 'root', name: 'Root Admin' },
      {
        pool: platformConn.pool,
        platformSecret,
        nowMs,
        log: () => undefined,
        generatePassword: () => adminPassword,
        generateSecret: () => totpSecret,
      },
    );

    const baseEnv = {
      NODE_ENV: 'test',
      PORT: '3000',
      HOST: '127.0.0.1',
      DATABASE_URL: appUri.toString(),
      JWT_SECRET: jwtSecret,
      CORS_ORIGINS: 'http://localhost:5173',
    };
    const common = {
      conn: appConn,
      jwtService: new CloudJwtService(jwtSecret),
      authStore: new CloudAuthStore(appConn.pool),
      clock: { nowMs: () => nowMs },
      idGen,
    };
    server = await buildCloudServer({
      ...common,
      config: loadCloudConfig({
        ...baseEnv,
        PLATFORM_DATABASE_URL: platformUri.toString(),
        PLATFORM_JWT_SECRET: platformSecret,
      }),
      platformConn,
    });
    serverWithoutPlatform = await buildCloudServer({ ...common, config: loadCloudConfig(baseEnv) });
  }, 180_000);

  afterAll(async () => {
    await server?.close();
    await serverWithoutPlatform?.close();
    await platformConn?.pool.end();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('configuration: both platform settings or none, and a secret of its own', () => {
    const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: jwtSecret };
    expect(() => loadCloudConfig({ ...base, PLATFORM_JWT_SECRET: platformSecret })).toThrow(
      /must be set together/,
    );
    expect(() =>
      loadCloudConfig({
        ...base,
        PLATFORM_DATABASE_URL: 'postgres://p',
        PLATFORM_JWT_SECRET: jwtSecret,
      }),
    ).toThrow(/must differ/);
  });

  it('without platform settings the panel API does not exist', async () => {
    const res = await serverWithoutPlatform.inject({
      method: 'POST',
      url: '/api/v1/platform/auth/login',
      payload: { login: 'root', password: adminPassword, code: '000000' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('the tenant runtime role cannot read or write the platform tables', async () => {
    for (const table of ['platform_admins', 'platform_sessions', 'platform_audit_log']) {
      await expect(appConn.pool.query(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toThrow(
        /permission denied/,
      );
    }
    await expect(
      appConn.pool.query(`UPDATE platform_admins SET status = 'active'`),
    ).rejects.toThrow(/permission denied/);
  });

  it('role passwords follow the environment; privileged and unknown roles are never touched', async () => {
    const [before] = await q<{ rolcanlogin: boolean }>(
      'SELECT rolcanlogin FROM pg_roles WHERE rolname = $1',
      [PG_PLATFORM_ROLE_NAME],
    );
    expect(before?.rolcanlogin).toBe(true); // set by the migration step (the migration itself creates it NOLOGIN)
    const uri = new URL(container.getConnectionUri());
    const connects = async (password: string) => {
      uri.username = PG_PLATFORM_ROLE_NAME;
      uri.password = password;
      const c = createCloudPgPool({ connectionString: uri.toString() });
      try {
        await c.pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      } finally {
        await c.pool.end();
      }
    };
    const original = 'test-platform-role-password-123456789';
    expect(await connects(original)).toBe(true);
    // .env changed: the next deploy makes the database follow, and a second run changes nothing.
    expect(
      await syncPgRolePassword(adminConn.pool, PG_PLATFORM_ROLE_NAME, "new'pw\with$chars"),
    ).toBe(true);
    expect(await connects(original)).toBe(false);
    expect(await connects("new'pw\with$chars")).toBe(true);
    expect(await syncPgRolePassword(adminConn.pool, PG_PLATFORM_ROLE_NAME, original)).toBe(true);
    expect(await connects(original)).toBe(true);

    expect(await syncPgRolePassword(adminConn.pool, 'no_such_role', 'x')).toBe(false);
    const admin = new URL(container.getConnectionUri()).username;
    await expect(syncPgRolePassword(adminConn.pool, admin, 'x')).rejects.toThrow(/privileged/);
    await expect(syncPgRolePassword(adminConn.pool, 'bad"name', 'x')).rejects.toThrow(/identifier/);
  });

  it('the platform role is an ordinary role: no superuser, no bypassrls, no delete', async () => {
    const [role] = await q<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean }>(
      'SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = $1',
      [PG_PLATFORM_ROLE_NAME],
    );
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
    await expect(platformConn.pool.query('DELETE FROM cloud_organizations')).rejects.toThrow(
      /permission denied/,
    );
    // Tenant data outside the explicit list stays invisible to it.
    await expect(platformConn.pool.query('SELECT 1 FROM sales LIMIT 1')).rejects.toThrow(
      /permission denied/,
    );
  });

  it('sign-in needs the password AND a fresh code; one answer for every wrong combination', async () => {
    tick();
    const wrongPassword = await platformLogin({ login: 'root', password: 'nope', code: code() });
    const wrongCode = await platformLogin({
      login: 'root',
      password: adminPassword,
      code: '000000',
    });
    const unknown = await platformLogin({ login: 'ghost', password: adminPassword, code: code() });
    for (const res of [wrongPassword, wrongCode, unknown]) {
      expect(res.statusCode).toBe(401);
      expect(json<{ message: string }>(res).message).toBe('Invalid credentials');
    }
    // The shared sign-in page sends the password first: a correct one is asked for the code, gets
    // no session, and a wrong one gets the same answer as everything else.
    const noCode = await platformLogin({ login: 'root', password: adminPassword });
    expect(noCode.statusCode).toBe(401);
    expect(json<{ code: string }>(noCode).code).toBe('TOTP_REQUIRED');
    expect(noCode.headers['set-cookie']).toBeUndefined();
    expect(noCode.payload).not.toContain('accessToken');
    const noCodeWrong = await platformLogin({ login: 'root', password: 'nope' });
    expect(json<{ code?: string }>(noCodeWrong).code).toBeUndefined();

    const ok = await platformLogin({ login: 'root', password: adminPassword, code: code() });
    expect(ok.statusCode, ok.payload).toBe(200);
    expect(String(ok.headers['set-cookie'])).toMatch(
      /^mezon_platform_refresh=.+; Path=\/api\/v1\/platform\/auth; HttpOnly; SameSite=Strict/,
    );
    // The same code a second time (a captured code) is refused.
    const replay = await platformLogin({ login: 'root', password: adminPassword, code: code() });
    expect(replay.statusCode).toBe(401);
  });

  it('cabinet and platform tokens are not interchangeable', async () => {
    const platform = await platformToken();
    const cabinetRes = await cabinetLogin('plat_a@guzar.uz', ownerPassword);
    expect(cabinetRes.statusCode, cabinetRes.payload).toBe(200);
    const cabinet = json<{ accessToken: string }>(cabinetRes).accessToken;

    expect((await call('GET', '/api/v1/platform/organizations', cabinet)).statusCode).toBe(401);
    expect((await call('GET', '/api/v1/platform/organizations', 'not-a-token')).statusCode).toBe(
      401,
    );
    expect((await call('GET', '/api/v1/admin/licence', platform)).statusCode).toBe(401);
    expect((await call('GET', '/api/v1/platform/me', platform)).statusCode).toBe(200);
  });

  it('refresh rotates the session cookie; a stolen old cookie kills the session', async () => {
    tick();
    const login = await platformLogin({ login: 'root', password: adminPassword, code: code() });
    const cookie1 = String(login.headers['set-cookie']).split(';')[0] ?? '';
    const refresh = (
      cookie: string,
      headers: Record<string, string> = { 'x-mezon-platform': '1' },
    ) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/platform/auth/refresh',
        headers: { cookie, ...headers },
      });
    expect((await refresh(cookie1, {})).statusCode).toBe(400); // CSRF header missing
    const r1 = await refresh(cookie1);
    expect(r1.statusCode, r1.payload).toBe(200);
    const cookie2 = String(r1.headers['set-cookie']).split(';')[0] ?? '';
    expect(cookie2).not.toBe(cookie1);
    const token = json<{ accessToken: string }>(r1).accessToken;
    expect((await call('GET', '/api/v1/platform/me', token)).statusCode).toBe(200);

    // The old cookie is used again: treated as theft, the whole session ends.
    expect((await refresh(cookie1)).statusCode).toBe(401);
    expect((await refresh(cookie2)).statusCode).toBe(401);
    expect((await call('GET', '/api/v1/platform/me', token)).statusCode).toBe(401);
  });

  it('logout ends the session at once (the access token stops working too)', async () => {
    tick();
    const login = await platformLogin({ login: 'root', password: adminPassword, code: code() });
    const token = json<{ accessToken: string }>(login).accessToken;
    const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
    expect((await call('GET', '/api/v1/platform/me', token)).statusCode).toBe(200);
    const out = await server.inject({
      method: 'POST',
      url: '/api/v1/platform/auth/logout',
      headers: { cookie, 'x-mezon-platform': '1' },
    });
    expect(out.statusCode).toBe(200);
    expect((await call('GET', '/api/v1/platform/me', token)).statusCode).toBe(401);
  });

  it('a session ends after 8 hours whatever happens', async () => {
    const token = await platformToken();
    const before = nowMs;
    tick(8 * 60 * 60 * 1000 + 1000);
    // The JWT itself is checked against real time, so this proves the DATABASE session check.
    expect((await call('GET', '/api/v1/platform/me', token)).statusCode).toBe(401);
    nowMs = before;
  });

  it('a session left idle for 30 minutes cannot be refreshed any more', async () => {
    tick();
    const login = await platformLogin({ login: 'root', password: adminPassword, code: code() });
    const refresh = (cookie: string) =>
      server.inject({
        method: 'POST',
        url: '/api/v1/platform/auth/refresh',
        headers: { cookie, 'x-mezon-platform': '1' },
      });
    const before = nowMs;
    // In use: a refresh after 29 minutes keeps the session and restarts the idle clock.
    tick(29 * 60 * 1000);
    const kept = await refresh(String(login.headers['set-cookie']).split(';')[0] ?? '');
    expect(kept.statusCode, kept.payload).toBe(200);
    tick(31 * 60 * 1000);
    const cookie = String(kept.headers['set-cookie']).split(';')[0] ?? '';
    expect((await refresh(cookie)).statusCode).toBe(401);
    // Closed for good, not merely refused once.
    nowMs = before;
    expect((await refresh(cookie)).statusCode).toBe(401);
  });

  it('lists every organization with its counters, and searches by name', async () => {
    const token = await platformToken();
    const all = await call('GET', '/api/v1/platform/organizations', token);
    expect(all.statusCode, all.payload).toBe(200);
    const orgs = json<{
      organizations: Array<{ id: string; name: string; stores: number; users: number }>;
    }>(all).organizations;
    expect(orgs.map((o) => o.id).sort()).toEqual([orgA, orgB].sort());
    expect(orgs.find((o) => o.id === orgA)).toMatchObject({
      stores: 1,
      users: 1,
      status: 'active',
    });

    const found = await call('GET', '/api/v1/platform/organizations?search=plat_b', token);
    expect(
      json<{ organizations: Array<{ id: string }> }>(found).organizations.map((o) => o.id),
    ).toEqual([orgB]);
    // `%` is searched literally, not as a wildcard.
    const literal = await call('GET', '/api/v1/platform/organizations?search=%25', token);
    expect(json<{ organizations: unknown[] }>(literal).organizations).toEqual([]);

    const detail = await call('GET', `/api/v1/platform/organizations/${orgA}`, token);
    expect(detail.statusCode, detail.payload).toBe(200);
    expect(json<Record<string, unknown>>(detail)).toMatchObject({
      organization: { id: orgA, status: 'active' },
      users: [{ id: ownerA, login: 'plat_a@guzar.uz', role: 'owner' }],
      licence: { state: 'trial' },
    });
    const overview = await call('GET', '/api/v1/platform/overview', token);
    expect(json<{ totals: { organizations: number } }>(overview).totals.organizations).toBe(2);
  });

  it('the overview names what needs attention: silent registers, ending licences, refused sign-ins', async () => {
    const token = await platformToken();
    const store = await adminConn.pool.query<{ id: string }>(
      'SELECT id FROM cloud_stores WHERE organization_id = $1 LIMIT 1',
      [orgA],
    );
    const storeId = store.rows[0]?.id;
    const day = 24 * 60 * 60 * 1000;
    const silentId = idGen.nextId();
    const freshId = idGen.nextId();
    const insert = `INSERT INTO cloud_devices (id, organization_id, store_id, device_id, name, platform,
        app_version, status, last_seen_at_ms, created_at_ms, updated_at_ms)
      VALUES ($1, $2, $3, $4, $5, 'windows', '1.0.0', 'active', $6, $6, $6)`;
    await adminConn.pool.query(insert, [
      silentId,
      orgA,
      storeId,
      idGen.nextId(),
      'Kassa jim',
      String(BigInt(nowMs) - BigInt(2 * day)),
    ]);
    await adminConn.pool.query(insert, [
      freshId,
      orgA,
      storeId,
      idGen.nextId(),
      'Kassa faol',
      String(BigInt(nowMs) - 60_000n),
    ]);
    try {
      await platformLogin({ login: 'ghost', password: 'wrong-password-123', code: '000000' });
      const res = await call('GET', '/api/v1/platform/overview', token);
      expect(res.statusCode, res.payload).toBe(200);
      const body = json<{
        totals: { activeDevices: number };
        attention: {
          silentDevicesCount: number;
          silentDevices: Array<{ organizationId: string; deviceName: string; storeName: string }>;
          expiringLicencesCount: number;
          lockedUsers: number;
          newOrganizations: number;
          failedStaffLogins: number;
        };
      }>(res);
      expect(body.totals.activeDevices).toBe(2);
      expect(body.attention.silentDevicesCount).toBe(1);
      expect(body.attention.silentDevices).toMatchObject([
        { organizationId: orgA, deviceName: 'Kassa jim' },
      ]);
      expect(body.attention.silentDevices[0]?.storeName).not.toBe('');
      expect(body.attention.expiringLicencesCount).toBe(0);
      expect(body.attention.failedStaffLogins).toBeGreaterThanOrEqual(1);
      expect(body.attention.newOrganizations).toBeGreaterThanOrEqual(0);
      // The tenant runtime role still cannot reach the journal the counters read.
      await expect(
        appConn.pool.query('SELECT 1 FROM platform_audit_log LIMIT 1'),
      ).rejects.toThrow();
    } finally {
      await adminConn.pool.query('DELETE FROM cloud_devices WHERE id = ANY($1::uuid[])', [
        [silentId, freshId],
      ]);
    }
  });

  it('blocking an organization stops its sign-in and its open cabinet at once; unblocking restores', async () => {
    const token = await platformToken();
    const cabinet = json<{ accessToken: string }>(
      await cabinetLogin('plat_b@guzar.uz', ownerPassword),
    ).accessToken;
    expect((await call('GET', '/api/v1/admin/licence', cabinet)).statusCode).toBe(200);

    const noReason = await call('POST', `/api/v1/platform/organizations/${orgB}/block`, token, {});
    expect(noReason.statusCode).toBe(400);
    const block = await call('POST', `/api/v1/platform/organizations/${orgB}/block`, token, {
      reason: "To'lov qilinmagan",
    });
    expect(block.statusCode, block.payload).toBe(200);

    const blocked = await call('GET', '/api/v1/admin/licence', cabinet);
    expect(blocked.statusCode).toBe(403);
    expect(json<{ code: string }>(blocked).code).toBe('ORG_BLOCKED');
    expect((await cabinetLogin('plat_b@guzar.uz', ownerPassword)).statusCode).toBe(401);
    const [tokens] = await q<{ live: string }>(
      `SELECT count(*) AS live FROM cloud_refresh_tokens
        WHERE organization_id = $1 AND revoked_at_ms IS NULL`,
      [orgB],
    );
    expect(Number(tokens?.live)).toBe(0);
    // The other organization is untouched.
    expect((await cabinetLogin('plat_a@guzar.uz', ownerPassword)).statusCode).toBe(200);

    const unblock = await call('POST', `/api/v1/platform/organizations/${orgB}/unblock`, token, {
      reason: "To'landi",
    });
    expect(unblock.statusCode).toBe(200);
    expect((await call('GET', '/api/v1/admin/licence', cabinet)).statusCode).toBe(200);
    expect((await cabinetLogin('plat_b@guzar.uz', ownerPassword)).statusCode).toBe(200);
  });

  it('resets an owner password: one-time password works, the old one and old sessions do not', async () => {
    const token = await platformToken();
    expect((await cabinetLogin('plat_a@guzar.uz', ownerPassword)).statusCode).toBe(200);
    const res = await call(
      'POST',
      `/api/v1/platform/organizations/${orgA}/users/${ownerA}/reset-password`,
      token,
      { reason: 'Egasi parolni unutdi' },
    );
    expect(res.statusCode, res.payload).toBe(200);
    const temp = json<{ temporaryPassword: string }>(res).temporaryPassword;
    expect(temp.length).toBeGreaterThanOrEqual(16);

    expect((await cabinetLogin('plat_a@guzar.uz', ownerPassword)).statusCode).toBe(401);
    expect((await cabinetLogin('plat_a@guzar.uz', temp)).statusCode).toBe(200);
    // The password is in neither the journal nor the response of any list.
    const rows = await q<{ details_json: string }>(
      `SELECT details_json FROM platform_audit_log WHERE action = 'user.reset_password'`,
    );
    expect(rows.length).toBe(1);
    expect(rows[0]?.details_json).not.toContain(temp);

    // A user of another organization cannot be addressed through this organization's path.
    const cross = await call(
      'POST',
      `/api/v1/platform/organizations/${orgA}/users/${ownerB}/reset-password`,
      token,
      { reason: 'xato manzil' },
    );
    expect(cross.statusCode).toBe(404);
    expect((await cabinetLogin('plat_b@guzar.uz', ownerPassword)).statusCode).toBe(200);
  });

  it('blocks and unblocks one cabinet user', async () => {
    const token = await platformToken();
    const url = `/api/v1/platform/organizations/${orgB}/users/${ownerB}`;
    expect(
      (await call('POST', `${url}/block`, token, { reason: 'Shubhali kirish' })).statusCode,
    ).toBe(200);
    expect((await cabinetLogin('plat_b@guzar.uz', ownerPassword)).statusCode).toBe(403);
    expect(
      (await call('POST', `${url}/unblock`, token, { reason: 'Tekshirildi' })).statusCode,
    ).toBe(200);
    expect((await cabinetLogin('plat_b@guzar.uz', ownerPassword)).statusCode).toBe(200);
  });

  it('ends every cabinet sign-in of one user without touching the password', async () => {
    const token = await platformToken();
    type Users = {
      users: Array<{ id: string; activeSessions: number; lastSessionAtMs: number | null }>;
    };
    const sessionsOf = async () =>
      json<Users>(await call('GET', '/api/v1/platform/users?search=plat_b', token)).users.find(
        (u) => u.id === ownerB,
      )!;
    await q('UPDATE cloud_refresh_tokens SET revoked_at_ms = 1 WHERE user_id = $1', [ownerB]);
    expect(await sessionsOf()).toMatchObject({ activeSessions: 0, lastSessionAtMs: null });
    const first = await cabinetLogin('plat_b@guzar.uz', ownerPassword);
    const second = await cabinetLogin('plat_b@guzar.uz', ownerPassword);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    const before = await sessionsOf();
    expect(before.activeSessions).toBe(2);
    expect(before.lastSessionAtMs).toBe(Number(nowMs));
    const detail = json<Users>(await call('GET', `/api/v1/platform/organizations/${orgB}`, token));
    expect(detail.users.find((u) => u.id === ownerB)!.activeSessions).toBe(2);

    const url = `/api/v1/platform/organizations/${orgB}/users/${ownerB}/sessions/revoke`;
    expect((await call('POST', url, token, {})).statusCode).toBe(400);
    expect(
      (
        await call(
          'POST',
          `/api/v1/platform/organizations/${orgA}/users/${ownerB}/sessions/revoke`,
          token,
          { reason: 'boshqa tashkilot' },
        )
      ).statusCode,
    ).toBe(404);
    const res = await call('POST', url, token, { reason: 'Telefon yoʻqolgan' });
    expect(res.statusCode, res.payload).toBe(200);
    expect(json<{ revoked: number }>(res).revoked).toBe(2);
    expect((await sessionsOf()).activeSessions).toBe(0);
    // The old sign-in cannot be continued; the password still works.
    const cookie = first.cookies.find((c) => c.value.length > 20);
    if (cookie) {
      const refreshed = await server.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/refresh',
        headers: { 'x-mezon-admin': '1' },
        cookies: { [cookie.name]: cookie.value },
      });
      expect(refreshed.statusCode).toBe(401);
    }
    expect((await cabinetLogin('plat_b@guzar.uz', ownerPassword)).statusCode).toBe(200);
    const journal = await q<{ details_json: string; target_org_id: string }>(
      "SELECT details_json, target_org_id FROM platform_audit_log WHERE action = 'user.sessions_revoke'",
    );
    expect(journal).toHaveLength(1);
    expect(journal[0].target_org_id).toBe(orgB);
    expect(JSON.parse(journal[0].details_json)).toEqual({
      reason: 'Telefon yoʻqolgan',
      revoked: 2,
    });
  });

  it('dangerous actions need a code typed within the last 5 minutes', async () => {
    const token = await platformToken();
    const url = `/api/v1/platform/organizations/${orgB}/users/${ownerB}`;
    tick(6 * 60 * 1000);
    const stale = await call('POST', `${url}/block`, token, { reason: 'Eskirgan tasdiq' });
    expect(stale.statusCode).toBe(403);
    expect(json<{ code: string }>(stale).code).toBe('CONFIRM_REQUIRED');
    expect((await cabinetLogin('plat_b@guzar.uz', ownerPassword)).statusCode).toBe(200);
    // Reading stays open: only the dangerous actions are closed.
    expect((await call('GET', '/api/v1/platform/organizations', token)).statusCode).toBe(200);

    const wrong = await call('POST', '/api/v1/platform/auth/confirm', token, { code: '000000' });
    expect(wrong.statusCode).toBe(403);
    expect(json<{ code: string }>(wrong).code).toBe('CODE_INVALID');
    const fresh = code();
    expect(
      (await call('POST', '/api/v1/platform/auth/confirm', token, { code: fresh })).statusCode,
    ).toBe(200);
    // The same code is not accepted twice.
    expect(
      (await call('POST', '/api/v1/platform/auth/confirm', token, { code: fresh })).statusCode,
    ).toBe(403);
    expect((await call('POST', `${url}/block`, token, { reason: 'Tasdiqlandi' })).statusCode).toBe(
      200,
    );
    expect(
      (await call('POST', `${url}/unblock`, token, { reason: 'Sinov tugadi' })).statusCode,
    ).toBe(200);
  });

  it('enters an organization as its owner with a short, journaled, non-refreshable token', async () => {
    const token = await platformToken();
    const res = await call('POST', `/api/v1/platform/organizations/${orgB}/enter`, token, {
      reason: 'Egasi narxni o‘zgartira olmayapti',
    });
    expect(res.statusCode, res.payload).toBe(200);
    const body = json<{ accessToken: string; user: { organizationId: string; role: string } }>(res);
    expect(body.user).toMatchObject({ organizationId: orgB, role: 'owner' });
    const claims = await new CloudJwtService(jwtSecret).verifyAccessToken(body.accessToken);
    expect(claims).toMatchObject({ org: orgB, sub: ownerB, role: 'owner' });
    expect(typeof claims.imp).toBe('string');
    expect(res.headers['set-cookie']).toBeUndefined();

    // It is a real cabinet token for that organization only.
    const licence = await call('GET', '/api/v1/admin/licence', body.accessToken);
    expect(licence.statusCode, licence.payload).toBe(200);

    // A blocked organization can still be entered and fixed by the superadmin.
    await call('POST', `/api/v1/platform/organizations/${orgB}/block`, token, { reason: 'sinov' });
    expect((await call('GET', '/api/v1/admin/licence', body.accessToken)).statusCode).toBe(200);
    await call('POST', `/api/v1/platform/organizations/${orgB}/unblock`, token, {
      reason: 'sinov',
    });

    const [entry] = await q<{ admin_login: string; target_org_id: string; details_json: string }>(
      `SELECT admin_login, target_org_id, details_json FROM platform_audit_log
        WHERE action = 'organization.enter'`,
    );
    expect(entry).toMatchObject({ admin_login: 'root', target_org_id: orgB });
    expect(entry?.details_json).not.toContain(body.accessToken);
  });

  it('creates an organization with its first store and owner', async () => {
    const token = await platformToken();
    const payload = {
      name: 'Yangi Do‘kon MChJ',
      storeName: 'Markaziy',
      storeCode: 'main',
      ownerName: 'Yangi Ega',
      ownerLogin: 'Yangi@Guzar.UZ',
    };
    const res = await call('POST', '/api/v1/platform/organizations', token, payload);
    expect(res.statusCode, res.payload).toBe(201);
    const body = json<{
      organization: { id: string };
      owner: { login: string; temporaryPassword: string };
    }>(res);
    expect(body.owner.login).toBe('yangi@guzar.uz');
    expect((await cabinetLogin('yangi@guzar.uz', body.owner.temporaryPassword)).statusCode).toBe(
      200,
    );
    const again = await call('POST', '/api/v1/platform/organizations', token, payload);
    expect(again.statusCode).toBe(409);
    expect(json<{ code: string }>(again).code).toBe('LOGIN_TAKEN');
  });

  it('invoices follow the licence; an invented licence is refused', async () => {
    const token = await platformToken();
    const invoice = await call('POST', `/api/v1/platform/organizations/${orgA}/invoices`, token, {
      period: '2026-12',
    });
    // Trial: no plan, so nothing to bill.
    expect(invoice.statusCode).toBe(409);
    const forged = await call('POST', `/api/v1/platform/organizations/${orgA}/licences`, token, {
      envelope: { keyId: 'x', signature: 'AAAA', payload: { organizationId: orgA, plan: 'pro' } },
    });
    expect(forged.statusCode).toBe(422);
  });

  it('the journal records who did what, and nobody can rewrite it', async () => {
    const token = await platformToken();
    const res = await call('GET', `/api/v1/platform/audit?organizationId=${orgB}&limit=200`, token);
    expect(res.statusCode, res.payload).toBe(200);
    const entries = json<{
      entries: Array<{ action: string; adminLogin: string; details: { reason?: string } }>;
    }>(res).entries;
    const actions = entries.map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'organization.block',
        'organization.unblock',
        'organization.enter',
        'user.block',
      ]),
    );
    expect(entries.every((e) => e.adminLogin === 'root')).toBe(true);
    expect(entries.find((e) => e.action === 'organization.block')?.details.reason).toBeTruthy();

    const failed = await q<{ n: string }>(
      `SELECT count(*) AS n FROM platform_audit_log WHERE action = 'auth.login' AND outcome = 'denied'`,
    );
    expect(Number(failed[0]?.n)).toBeGreaterThanOrEqual(3);

    // Neither the platform role nor the database owner can change or remove an entry.
    for (const conn of [platformConn, adminConn]) {
      await expect(conn.pool.query(`UPDATE platform_audit_log SET action = 'x'`)).rejects.toThrow(
        /permission denied|append-only/,
      );
      await expect(conn.pool.query('DELETE FROM platform_audit_log')).rejects.toThrow(
        /permission denied|append-only/,
      );
    }
    await expect(adminConn.pool.query('TRUNCATE platform_audit_log')).rejects.toThrow(
      /append-only/,
    );
  });

  it('stage 10: settings and business types are edited in the panel; a type fills the merchant settings', async () => {
    const token = await platformToken();

    // Every setting, with its value in force and where it comes from.
    const list = await call('GET', '/api/v1/platform/settings', token);
    expect(list.statusCode, list.payload).toBe(200);
    type View = { key: string; value: unknown; source: string };
    const views = json<{ settings: View[] }>(list).settings;
    expect(views.find((v) => v.key === 'licence.online_kinds')).toMatchObject({
      value: [],
      source: 'default',
    });

    // A platform-only setting changes from the panel (it needed the CLI before), with a reason.
    const noReason = await call('POST', '/api/v1/platform/settings', token, {
      key: 'licence.online_kinds',
      value: ['alcohol'],
    });
    expect(noReason.statusCode).toBe(400);
    const bad = await call('POST', '/api/v1/platform/settings', token, {
      key: 'licence.online_kinds',
      value: 'alcohol',
      reason: 'Hududda ruxsat berildi',
    });
    expect(json<{ code: string }>(bad).code).toBe('SETTING_INVALID_VALUE');
    const set = await call('POST', '/api/v1/platform/settings', token, {
      key: 'licence.online_kinds',
      value: ['alcohol'],
      reason: 'Hududda ruxsat berildi',
    });
    expect(set.statusCode, set.payload).toBe(200);
    const after = json<{ settings: View[] }>(await call('GET', '/api/v1/platform/settings', token));
    expect(after.settings.find((v) => v.key === 'licence.online_kinds')).toMatchObject({
      value: ['alcohol'],
      source: 'platform',
    });
    // An organization's own override, seen and removed.
    expect(
      (
        await call('POST', '/api/v1/platform/settings', token, {
          key: 'booking.slot_step_min',
          scope: { kind: 'organization', id: orgB },
          value: 30,
          reason: 'Sotuvchi soʻradi',
        })
      ).statusCode,
    ).toBe(200);
    const forOrg = json<{ settings: View[] }>(
      await call('GET', `/api/v1/platform/settings?organizationId=${orgB}`, token),
    );
    expect(forOrg.settings.find((v) => v.key === 'booking.slot_step_min')).toMatchObject({
      value: 30,
      source: 'organization',
    });

    // A new business type without a release: modules from the catalog and a settings preset.
    const types = json<{ businessTypes: { key: string }[]; moduleCatalog: { key: string }[] }>(
      await call('GET', '/api/v1/platform/business-types', token),
    );
    expect(types.businessTypes.map((t) => t.key)).toContain('wholesale');
    expect(types.moduleCatalog.map((m) => m.key)).toContain('b2b');
    const typeBody = {
      key: 'bakery',
      name: { 'uz-Latn': 'Novvoyxona', ru: 'Пекарня' },
      modules: ['goods_stock', 'prepared_food', 'kitchen', 'pickup'],
      requiredDocuments: [],
      settingsPreset: { 'shop.kitchen.show_new': true, 'booking.slot_step_min': 20 },
      sortOrder: 15,
      isActive: true,
      reason: 'Yangi biznes turi',
    };
    const badPreset = await call('POST', '/api/v1/platform/business-types', token, {
      ...typeBody,
      settingsPreset: { 'licence.online_kinds': ['alcohol'], 'shop.kitchen.show_new': 'ha' },
    });
    expect(json<{ code: string; details: { keys: string[] } }>(badPreset)).toMatchObject({
      code: 'PRESET_INVALID',
      details: { keys: ['licence.online_kinds', 'shop.kitchen.show_new'] },
    });
    const created = await call('POST', '/api/v1/platform/business-types', token, typeBody);
    expect(created.statusCode, created.payload).toBe(201);
    const audit = await q<{ action: string }>(
      `SELECT action FROM platform_audit_log WHERE target_id = 'bakery'`,
    );
    expect(audit.map((a) => a.action)).toEqual(['business_type.create']);

    // The merchant picks it in the cabinet: the preset fills what the merchant has not set itself
    // (booking.slot_step_min was set for this organization above, so it stays 30).
    const cabinet = json<{ accessToken: string }>(
      await cabinetLogin('plat_b@guzar.uz', ownerPassword),
    ).accessToken;
    const cabTypes = await call('GET', '/api/v1/business/types', cabinet);
    expect(
      json<{ businessTypes: { key: string }[] }>(cabTypes).businessTypes.map((t) => t.key),
    ).toContain('bakery');
    const pick = await server.inject({
      method: 'PUT',
      url: '/api/v1/business/profile',
      headers: { authorization: `Bearer ${cabinet}` },
      payload: { businessTypeKey: 'bakery', modules: ['goods_stock', 'kitchen'] },
    });
    expect(pick.statusCode, pick.payload).toBe(200);
    expect(json<{ appliedSettings: string[] }>(pick).appliedSettings).toEqual([
      'shop.kitchen.show_new',
    ]);
    const mine = json<{ settings: View[] }>(
      await call('GET', `/api/v1/platform/settings?organizationId=${orgB}`, token),
    );
    expect(mine.settings.find((v) => v.key === 'shop.kitchen.show_new')).toMatchObject({
      value: true,
      source: 'organization',
    });
    expect(mine.settings.find((v) => v.key === 'booking.slot_step_min')?.value).toBe(30);
    // A module the type does not have is refused.
    const foreign = await server.inject({
      method: 'PUT',
      url: '/api/v1/business/profile',
      headers: { authorization: `Bearer ${cabinet}` },
      payload: { businessTypeKey: 'bakery', modules: ['b2b'] },
    });
    expect(foreign.statusCode).toBe(400);

    // Switching the type off hides it from the cabinet list.
    expect(
      (
        await call('POST', '/api/v1/platform/business-types', token, {
          ...typeBody,
          isActive: false,
          reason: 'Vaqtincha yopildi',
        })
      ).statusCode,
    ).toBe(200);
    const cabTypes2 = json<{ businessTypes: { key: string }[] }>(
      await call('GET', '/api/v1/business/types', cabinet),
    );
    expect(cabTypes2.businessTypes.map((t) => t.key)).not.toContain('bakery');
  });

  it('legal documents: drafted, published and withdrawn from the panel, each step journalled', async () => {
    const token = await platformToken();
    const list = async () =>
      json<{
        enabled: boolean;
        versions: Array<{ id: string; kind: string; version: number; status: string }>;
      }>(await call('GET', '/api/v1/platform/legal', token));
    expect(await list()).toMatchObject({ enabled: false, versions: [] });

    const seeded = await call('POST', '/api/v1/platform/legal/seed', token, { reason: 'boshlash' });
    expect(seeded.statusCode, seeded.payload).toBe(200);
    const kinds = json<{ created: string[] }>(seeded).created;
    expect(kinds.length).toBeGreaterThan(0);
    expect((await list()).versions.every((v) => v.status === 'draft')).toBe(true);

    const kind = kinds[0] ?? '';
    const draft = (document: Record<string, unknown>, reason = 'matn yangilandi') =>
      call('POST', '/api/v1/platform/legal/draft', token, { document, reason });
    // A document without a text, and a request without a reason: refused.
    const invalid = await draft({ kind, title: { 'uz-Latn': 'Sarlavha' } });
    expect(json<{ code: string }>(invalid).code).toBe('LEGAL_INVALID_DOCUMENT');
    expect(
      (await call('POST', '/api/v1/platform/legal/draft', token, { document: { kind } }))
        .statusCode,
    ).toBe(400);
    const saved = await draft({
      kind,
      title: { 'uz-Latn': 'Ommaviy oferta', ru: 'Публичная оферта' },
      body: { 'uz-Latn': '# Oferta. Sinov matni.', ru: '# Оферта. Тестовый текст.' },
    });
    expect(saved.statusCode, saved.payload).toBe(200);
    const version = json<{ id: string; version: number; status: string }>(saved);
    expect(version).toMatchObject({ version: 1, status: 'draft' });

    const full = json<{ title: Record<string, string>; body: Record<string, string> }>(
      await call('GET', `/api/v1/platform/legal/versions/${version.id}`, token),
    );
    expect(full.title.ru).toBe('Публичная оферта');
    expect(full.body['uz-Latn']).toContain('Sinov matni');

    const published = await call('POST', '/api/v1/platform/legal/publish', token, {
      kind,
      urgent: true,
      reason: 'yurist tasdiqladi',
    });
    expect(published.statusCode, published.payload).toBe(200);
    expect(json<{ status: string }>(published).status).toBe('published');
    // Nothing left to publish for this kind.
    const again = await call('POST', '/api/v1/platform/legal/publish', token, {
      kind,
      urgent: true,
      reason: 'takror',
    });
    expect(again.statusCode).toBe(404);
    expect(json<{ code: string }>(again).code).toBe('LEGAL_NO_DRAFT');

    const withdrawn = await call(
      'POST',
      `/api/v1/platform/legal/versions/${version.id}/withdraw`,
      token,
      { reason: 'xato matn chiqib ketdi' },
    );
    expect(withdrawn.statusCode, withdrawn.payload).toBe(200);
    expect((await list()).versions.find((v) => v.id === version.id)?.status).toBe('withdrawn');

    const journal = await q<{ action: string; target_id: string | null; details_json: string }>(
      `SELECT action, target_id, details_json FROM platform_audit_log
        WHERE action LIKE 'legal.%' ORDER BY created_at_ms, id`,
    );
    expect(journal.map((j) => j.action)).toEqual([
      'legal.seed',
      'legal.draft',
      'legal.publish',
      'legal.withdraw',
    ]);
    expect(journal[2]).toMatchObject({ target_id: kind });
    expect(journal[2]?.details_json).toContain('yurist tasdiqladi');
    // Without the panel's token nothing here answers.
    expect((await call('GET', '/api/v1/platform/legal', '')).statusCode).toBe(401);
  });

  it('staff are managed from the panel: created with one-time credentials, reset, disabled; never oneself', async () => {
    const token = await platformToken();
    const created = await call('POST', '/api/v1/platform/staff', token, {
      login: 'Operator.One',
      name: 'Operator One',
      role: 'superadmin',
      reason: 'yangi xodim',
    });
    expect(created.statusCode, created.payload).toBe(201);
    const creds = json<{ login: string; password: string; totpSecret: string; totpUri: string }>(
      created,
    );
    expect(creds.login).toBe('operator.one');
    expect(creds.totpUri).toContain('otpauth://totp/');
    expect(creds.totpUri).toContain(creds.totpSecret);

    const again = await call('POST', '/api/v1/platform/staff', token, {
      login: 'operator.one',
      name: 'Twice',
      reason: 'takror',
    });
    expect(again.statusCode).toBe(409);
    expect(json<{ code: string }>(again).code).toBe('LOGIN_TAKEN');
    // No reason, no account.
    expect(
      (await call('POST', '/api/v1/platform/staff', token, { login: 'no.reason', name: 'X' }))
        .statusCode,
    ).toBe(400);

    // The new staff member signs in with exactly what was shown once.
    tick();
    const staffCode = () => totpCodeForStep(creds.totpSecret, totpStepAt(nowMs));
    const signIn = await platformLogin({
      login: 'operator.one',
      password: creds.password,
      code: staffCode(),
    });
    expect(signIn.statusCode, signIn.payload).toBe(200);
    const staffToken = json<{ accessToken: string }>(signIn).accessToken;

    const list = await call('GET', '/api/v1/platform/staff', staffToken);
    expect(
      json<{ staff: Array<{ login: string; self: boolean; status: string }> }>(list).staff,
    ).toMatchObject([
      { login: 'operator.one', self: true, status: 'active' },
      { login: 'root', self: false, status: 'active' },
    ]);
    expect(list.payload).not.toContain('argon2');
    expect(list.payload).not.toContain(creds.totpSecret);

    // Nobody disables or resets their own account from the panel.
    for (const action of ['disable', 'reset']) {
      const self = await call('POST', `/api/v1/platform/staff/operator.one/${action}`, staffToken, {
        reason: 'oʻzimni',
      });
      expect(self.statusCode, action).toBe(409);
      expect(json<{ code: string }>(self).code).toBe('STAFF_SELF');
    }
    expect(
      (await call('POST', '/api/v1/platform/staff/ghost.user/disable', token, { reason: 'yoʻq' }))
        .statusCode,
    ).toBe(404);

    // Reset: the old password and secret die together with the open session.
    const reset = await call('POST', '/api/v1/platform/staff/operator.one/reset', token, {
      reason: 'telefon yoʻqoldi',
    });
    expect(reset.statusCode, reset.payload).toBe(200);
    const fresh = json<{ password: string; totpSecret: string }>(reset);
    expect(fresh.password).not.toBe(creds.password);
    expect(fresh.totpSecret).not.toBe(creds.totpSecret);
    expect((await call('GET', '/api/v1/platform/me', staffToken)).statusCode).toBe(401);
    tick();
    const freshSignIn = await platformLogin({
      login: 'operator.one',
      password: fresh.password,
      code: totpCodeForStep(fresh.totpSecret, totpStepAt(nowMs)),
    });
    expect(freshSignIn.statusCode, freshSignIn.payload).toBe(200);
    const freshToken = json<{ accessToken: string }>(freshSignIn).accessToken;

    // Disable: the session stops at once and sign-in is refused; enable brings it back.
    const disabled = await call('POST', '/api/v1/platform/staff/operator.one/disable', token, {
      reason: 'ishdan ketdi',
    });
    expect(disabled.statusCode, disabled.payload).toBe(200);
    expect((await call('GET', '/api/v1/platform/me', freshToken)).statusCode).toBe(401);
    tick();
    const refused = await platformLogin({
      login: 'operator.one',
      password: fresh.password,
      code: totpCodeForStep(fresh.totpSecret, totpStepAt(nowMs)),
    });
    expect(refused.statusCode).toBe(401);
    expect(
      (
        await call('POST', '/api/v1/platform/staff/operator.one/enable', token, {
          reason: 'qaytdi',
        })
      ).statusCode,
    ).toBe(200);

    // Every step is in the journal, with the reason and without any secret.
    const journal = await q<{ action: string; details_json: string }>(
      `SELECT action, details_json FROM platform_audit_log
        WHERE target_type = 'platform_admin' AND target_id = 'operator.one' ORDER BY created_at_ms, id`,
    );
    expect(journal.map((j) => j.action)).toEqual([
      'platform_admin.create',
      'platform_admin.reset',
      'platform_admin.disable',
      'platform_admin.enable',
    ]);
    const text = JSON.stringify(journal);
    expect(text).toContain('telefon yoʻqoldi');
    expect(text).not.toContain(fresh.password);
    expect(text).not.toContain(fresh.totpSecret);
    await call('POST', '/api/v1/platform/staff/operator.one/disable', token, {
      reason: 'tozalash',
    });
  });

  it('platform settings: listed, changed with a reason, validated, reset; credentials never come back', async () => {
    const token = await platformToken();
    type View = { key: string; value: unknown; defaultValue: unknown; source: string };
    const read = async () => {
      const res = await call('GET', '/api/v1/platform/settings', token);
      expect(res.statusCode, res.payload).toBe(200);
      return json<{ settings: View[]; secrets: Array<{ key: string; isSet: boolean }> }>(res);
    };
    const before = (await read()).settings.find((s) => s.key === 'identity.code.ttl_sec');
    expect(before).toMatchObject({ source: 'default' });
    expect(before?.value).toBe(before?.defaultValue);

    const change = (payload: Record<string, unknown>) =>
      call('POST', '/api/v1/platform/settings', token, payload);
    // No reason, an unknown key, a value outside the allowed range: all refused.
    expect((await change({ key: 'identity.code.ttl_sec', value: 600 })).statusCode).toBe(400);
    const unknown = await change({ key: 'no.such_key', value: 1, reason: 'sinov' });
    expect(json<{ code: string }>(unknown).code).toBe('SETTING_UNKNOWN_KEY');
    const bad = await change({ key: 'identity.code.ttl_sec', value: 5, reason: 'sinov' });
    expect(bad.statusCode).toBe(400);
    expect(json<{ code: string }>(bad).code).toBe('SETTING_INVALID_VALUE');

    const ok = await change({
      key: 'identity.code.ttl_sec',
      value: 600,
      reason: 'kod sekin kelyapti',
    });
    expect(ok.statusCode, ok.payload).toBe(200);
    expect((await read()).settings.find((s) => s.key === 'identity.code.ttl_sec')).toMatchObject({
      value: 600,
      source: 'platform',
    });
    const reset = await change({ key: 'identity.code.ttl_sec', value: null, reason: 'qaytarildi' });
    expect(reset.statusCode, reset.payload).toBe(200);
    expect((await read()).settings.find((s) => s.key === 'identity.code.ttl_sec')).toMatchObject({
      value: before?.defaultValue,
      source: 'default',
    });

    const journal = await q<{ action: string; admin_login: string; details_json: string }>(
      `SELECT action, admin_login, details_json FROM platform_audit_log
        WHERE target_type = 'setting' AND target_id = 'identity.code.ttl_sec'
        ORDER BY created_at_ms, id`,
    );
    // Only this key: the stage 10 test changes other settings in the same database.
    expect(journal.map((j) => j.action)).toEqual(['setting.change', 'setting.reset']);
    expect(journal[0]).toMatchObject({ admin_login: 'root' });
    expect(journal[0]?.details_json).toContain('kod sekin kelyapti');
    // The cabinet token opens nothing here.
    const cabinet = json<{ accessToken: string }>(
      await cabinetLogin('plat_a@guzar.uz', ownerPassword),
    ).accessToken;
    expect((await call('GET', '/api/v1/platform/settings', cabinet)).statusCode).toBe(401);
  });

  it('platform settings by scope: a region or an organization overrides the platform, with history', async () => {
    const token = await platformToken();
    const regionId = idGen.nextId();
    await q(
      `INSERT INTO platform_regions (id, created_at_ms, updated_at_ms, parent_id, kind, code, name_json)
       VALUES ($1, 1, 1, NULL, 'country', 'zz', $2)`,
      [regionId, JSON.stringify({ 'uz-Latn': 'Sinov hududi', ru: 'Тестовый регион' })],
    );
    type View = { key: string; value: unknown; source: string; scopes: string[] };
    const read = async (query = '') => {
      const res = await call('GET', `/api/v1/platform/settings${query}`, token);
      expect(res.statusCode, res.payload).toBe(200);
      return json<{ scope: { kind: string; id: string | null }; settings: View[] }>(res);
    };
    const KEY = 'billing.trial.days';
    const trial = async (query = '') => (await read(query)).settings.find((s) => s.key === KEY);
    const change = (payload: Record<string, unknown>) =>
      call('POST', '/api/v1/platform/settings', token, { key: KEY, ...payload });

    const regions = json<{ regions: Array<{ id: string; code: string; names: object }> }>(
      await call('GET', '/api/v1/platform/settings/regions', token),
    ).regions;
    expect(regions.find((r) => r.id === regionId)).toMatchObject({
      code: 'zz',
      names: { 'uz-Latn': 'Sinov hududi' },
    });

    const base = await trial();
    expect(base?.scopes).toEqual(expect.arrayContaining(['region', 'organization']));
    const platformValue = base?.value as number;

    // A scope nobody has, a platform scope with an id, a key that has no such scope: refused.
    const ghost = await change({
      value: platformValue + 1,
      reason: 'sinov',
      scope: { kind: 'organization', id: idGen.nextId() },
    });
    expect(json<{ code: string }>(ghost).code).toBe('SETTING_SCOPE_UNKNOWN');
    expect(
      (await change({ value: 1, reason: 'sinov', scope: { kind: 'platform', id: orgA } }))
        .statusCode,
    ).toBe(400);
    const notScoped = await call('POST', '/api/v1/platform/settings', token, {
      key: 'identity.code.ttl_sec',
      value: 600,
      reason: 'sinov',
      scope: { kind: 'organization', id: orgA },
    });
    expect(json<{ code: string }>(notScoped).code).toBe('SETTING_SCOPE_NOT_ALLOWED');
    expect(
      (await call('GET', `/api/v1/platform/settings?regionId=${idGen.nextId()}`, token)).statusCode,
    ).toBe(400);

    const forRegion = await change({
      value: platformValue + 5,
      reason: 'hudud uchun uzunroq sinov',
      urgent: true,
      scope: { kind: 'region', id: regionId },
    });
    expect(forRegion.statusCode, forRegion.payload).toBe(200);
    tick(1000);
    const forOrg = await change({
      value: platformValue + 9,
      reason: 'kelishuv boʻyicha',
      urgent: true,
      scope: { kind: 'organization', id: orgA },
    });
    expect(forOrg.statusCode, forOrg.payload).toBe(200);

    // The platform keeps its value; each scope sees its own.
    expect(await trial()).toMatchObject({ value: platformValue });
    expect(await trial(`?regionId=${regionId}`)).toMatchObject({
      value: platformValue + 5,
      source: 'region',
    });
    expect(await trial(`?organizationId=${orgA}`)).toMatchObject({
      value: platformValue + 9,
      source: 'organization',
    });
    expect(await trial(`?organizationId=${orgB}`)).toMatchObject({ value: platformValue });

    tick(1000);
    expect(
      (
        await change({
          value: null,
          reason: 'kelishuv tugadi',
          urgent: true,
          scope: { kind: 'organization', id: orgA },
        })
      ).statusCode,
    ).toBe(200);
    expect(await trial(`?organizationId=${orgA}`)).toMatchObject({ value: platformValue });

    const history = json<{
      history: Array<{ value: unknown; note: string | null; changedByName: string }>;
    }>(
      await call(
        'GET',
        `/api/v1/platform/settings/history?key=${KEY}&scopeKind=organization&scopeId=${orgA}`,
        token,
      ),
    ).history;
    expect(history.map((h) => h.value)).toEqual([null, platformValue + 9]);
    expect(history[1]).toMatchObject({ note: 'kelishuv boʻyicha' });
    expect(
      json<{ history: unknown[] }>(
        await call('GET', `/api/v1/platform/settings/history?key=${KEY}`, token),
      ).history,
    ).toEqual([]);
    const unknownKey = await call(
      'GET',
      '/api/v1/platform/settings/history?key=no.such_key',
      token,
    );
    expect(json<{ code: string }>(unknownKey).code).toBe('SETTING_UNKNOWN_KEY');

    // The journal ties an organization's change to that organization.
    const journal = await q<{ target_org_id: string | null; details_json: string }>(
      `SELECT target_org_id, details_json FROM platform_audit_log
        WHERE target_type = 'setting' AND target_id = $1 ORDER BY created_at_ms, id`,
      [KEY],
    );
    expect(journal.map((j) => j.target_org_id)).toEqual([null, orgA, orgA]);
    expect(journal[0]?.details_json).toContain(regionId);
  });

  it('server health: this process and the database, for any signed-in staff member only', async () => {
    expect((await call('GET', '/api/v1/platform/health', '')).statusCode).toBe(401);
    const res = await call('GET', '/api/v1/platform/health', await platformToken());
    expect(res.statusCode, res.payload).toBe(200);
    const health = json<{
      api: { uptimeSec: number; memoryMb: number; node: string };
      database: {
        ok: boolean;
        latencyMs: number;
        sizeBytes: number | null;
        connections: number | null;
        maxConnections: number | null;
        version: string | null;
      };
      warnings: string[];
    }>(res);
    expect(health.api.memoryMb).toBeGreaterThan(0);
    expect(health.api.node).toBe(process.version);
    expect(health.database.ok).toBe(true);
    expect(health.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(health.database.sizeBytes).toBeGreaterThan(0);
    expect(health.database.connections).toBeGreaterThan(0);
    expect(health.database.maxConnections).toBeGreaterThan(0);
    expect(health.database.version).toMatch(/^\d+/);
    expect(health.warnings).not.toContain('db_down');
  });

  it('support notes: written about an organization, listed newest first, never editable', async () => {
    const token = await platformToken();
    const note = (text: string, contact?: string) =>
      call('POST', `/api/v1/platform/organizations/${orgA}/notes`, token, {
        text,
        ...(contact ? { contact } : {}),
      });
    expect(
      (await note('Kassa ulanmayapti, qayta juftlash tushuntirildi', '+998901112233')).statusCode,
    ).toBe(201);
    tick(1000);
    expect((await note('Qayta qoʻngʻiroq: hammasi ishladi')).statusCode).toBe(201);
    expect((await note('x')).statusCode).toBe(400);
    expect(
      (
        await call('POST', `/api/v1/platform/organizations/${idGen.nextId()}/notes`, token, {
          text: 'yoʻq tashkilot',
        })
      ).statusCode,
    ).toBe(404);

    const list = await call(
      'GET',
      `/api/v1/platform/audit?organizationId=${orgA}&action=support.note`,
      token,
    );
    const entries = json<{
      entries: Array<{ adminLogin: string; details: { text: string; contact: string | null } }>;
    }>(list).entries;
    expect(entries.map((e) => e.details.text)).toEqual([
      'Qayta qoʻngʻiroq: hammasi ishladi',
      'Kassa ulanmayapti, qayta juftlash tushuntirildi',
    ]);
    expect(entries[1]).toMatchObject({
      adminLogin: 'root',
      details: { contact: '+998901112233' },
    });
    // Another organization's page does not show them.
    const other = await call(
      'GET',
      `/api/v1/platform/audit?organizationId=${orgB}&action=support.note`,
      token,
    );
    expect(json<{ entries: unknown[] }>(other).entries).toEqual([]);
    await expect(
      platformConn.pool.query(`UPDATE platform_audit_log SET details_json = '{}'`),
    ).rejects.toThrow();
  });

  it('shifts: started, paused and finished by the staff member; silence is marked; the report counts it', async () => {
    type Own = {
      shift: {
        id: string;
        onBreak: boolean;
        breakMs: number;
        idleMarks: number;
        idleMs: number;
        endedAtMs: number | null;
      } | null;
      idleMinutes: number;
    };
    const MINUTE = 60_000;
    let token = await platformToken();
    expect(json<Own>(await call('GET', '/api/v1/platform/shift', token))).toEqual({
      shift: null,
      idleMinutes: 15,
    });
    expect((await call('POST', '/api/v1/platform/shift/end', token)).statusCode).toBe(409);
    expect(
      (await call('POST', '/api/v1/platform/shift/break', token, { on: true })).statusCode,
    ).toBe(409);
    const started = await call('POST', '/api/v1/platform/shift/start', token);
    expect(started.statusCode, started.payload).toBe(201);
    const shiftId = json<Own>(started).shift!.id;
    const again = await call('POST', '/api/v1/platform/shift/start', token);
    expect(again.statusCode).toBe(409);
    expect(json<{ code: string }>(again).code).toBe('SHIFT_ALREADY_OPEN');

    const shiftRow = async () =>
      (
        await q<{ idle_marks: number; idle_total_ms: string; break_total_ms: string }>(
          'SELECT idle_marks, idle_total_ms, break_total_ms FROM platform_shifts WHERE id = $1',
          [shiftId],
        )
      )[0];
    /** Activity is noted beside the request, not inside it: wait until it has landed. */
    const settled = async (marks: number) => {
      for (let i = 0; i < 100 && (await shiftRow()).idle_marks !== marks; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      return shiftRow();
    };

    // Ten minutes of silence is not idleness; twenty is one mark with its length.
    tick(10 * MINUTE);
    token = await platformToken();
    await call('GET', '/api/v1/platform/overview', token);
    await new Promise((r) => setTimeout(r, 100));
    expect((await shiftRow()).idle_marks).toBe(0);
    tick(20 * MINUTE);
    token = await platformToken();
    await call('GET', '/api/v1/platform/overview', token);
    const idle = await settled(1);
    expect(idle.idle_marks).toBe(1);
    expect(Number(idle.idle_total_ms)).toBeGreaterThanOrEqual(20 * MINUTE);

    // A break is not idleness, however long.
    const paused = await call('POST', '/api/v1/platform/shift/break', token, { on: true });
    expect(paused.statusCode, paused.payload).toBe(200);
    expect(json<Own>(paused).shift!.onBreak).toBe(true);
    expect(
      (await call('POST', '/api/v1/platform/shift/break', token, { on: true })).statusCode,
    ).toBe(409);
    tick(30 * MINUTE);
    token = await platformToken();
    const resumed = await call('POST', '/api/v1/platform/shift/break', token, { on: false });
    expect(resumed.statusCode, resumed.payload).toBe(200);
    expect(json<Own>(resumed).shift!.breakMs).toBeGreaterThanOrEqual(30 * MINUTE);
    await call('GET', '/api/v1/platform/overview', token);
    await new Promise((r) => setTimeout(r, 100));
    expect((await shiftRow()).idle_marks).toBe(1);

    // Any role keeps its own shift; closing someone else's is the superadmin's, with a reason.
    const hired = await call('POST', '/api/v1/platform/staff', token, {
      login: 'shift.viewer',
      name: 'Smena Kuzatuvchi',
      reason: 'smena sinovi',
    });
    expect(hired.statusCode, hired.payload).toBe(201);
    const creds = json<{ password: string; totpSecret: string }>(hired);
    tick();
    const signIn = await platformLogin({
      login: 'shift.viewer',
      password: creds.password,
      code: totpCodeForStep(creds.totpSecret, totpStepAt(nowMs)),
    });
    const viewer = json<{ accessToken: string }>(signIn).accessToken;
    expect((await call('POST', '/api/v1/platform/shift/start', viewer)).statusCode).toBe(201);
    const refused = await call('POST', '/api/v1/platform/staff/root/shift/end', viewer, {
      reason: 'ruxsatsiz urinish',
    });
    expect(refused.statusCode).toBe(403);
    expect(
      (await call('POST', '/api/v1/platform/staff/shift.viewer/shift/end', token, {})).statusCode,
    ).toBe(400);
    const forced = await call('POST', '/api/v1/platform/staff/shift.viewer/shift/end', token, {
      reason: 'tugatishni unutgan',
    });
    expect(forced.statusCode, forced.payload).toBe(200);
    expect(
      (
        await call('POST', '/api/v1/platform/staff/shift.viewer/shift/end', token, {
          reason: 'ikkinchi marta',
        })
      ).statusCode,
    ).toBe(409);
    expect(
      await q('SELECT ended_by FROM platform_shifts WHERE ended_by IS NOT NULL ORDER BY id'),
    ).toEqual([{ ended_by: 'superadmin' }]);

    tick(5 * MINUTE);
    const ended = await call('POST', '/api/v1/platform/shift/end', token);
    expect(ended.statusCode, ended.payload).toBe(200);
    expect(json<Own>(ended).shift).toBeNull();

    // The report: hours without the break, the idle mark, and work counted from the journal.
    const report = await call('GET', '/api/v1/platform/staff/work', viewer);
    expect(report.statusCode, report.payload).toBe(200);
    const body = json<{
      targets: Record<string, number>;
      staff: Array<{
        login: string;
        shifts: number;
        workedMs: number;
        breakMs: number;
        idleMarks: number;
        actions: number;
        onShift: boolean;
      }>;
      shifts: Array<{ login: string; endedBy: string | null }>;
    }>(report);
    expect(body.targets).toMatchObject({
      idleMinutes: 15,
      longShiftHours: 12,
      firstResponseMinutes: 5,
      resolveHoursNormal: 24,
      resolveHoursUrgent: 1,
      reopenDays: 3,
      actionsPerHourLimit: 12,
    });
    const root = body.staff.find((s) => s.login === 'root')!;
    expect(root).toMatchObject({ shifts: 1, idleMarks: 1, onShift: false });
    expect(root.breakMs).toBeGreaterThanOrEqual(30 * MINUTE);
    expect(root.workedMs).toBeGreaterThanOrEqual(35 * MINUTE);
    expect(root.workedMs).toBeLessThan(45 * MINUTE);
    expect(root.actions).toBeGreaterThanOrEqual(2);
    expect(body.shifts.map((s) => [s.login, s.endedBy]).sort()).toEqual([
      ['root', 'self'],
      ['shift.viewer', 'superadmin'],
    ]);
    // A period with nothing in it, and periods that make no sense.
    const empty = json<typeof body>(
      await call('GET', '/api/v1/platform/staff/work?fromMs=1000&toMs=2000', token),
    );
    expect(empty.shifts).toEqual([]);
    expect(empty.staff.find((s) => s.login === 'root')).toMatchObject({ shifts: 0, actions: 0 });
    for (const bad of ['fromMs=2000&toMs=1000', `fromMs=0&toMs=${String(93 * 86_400_000)}`]) {
      expect((await call('GET', `/api/v1/platform/staff/work?${bad}`, token)).statusCode).toBe(400);
    }

    // The tenant runtime role has no way into the timesheet, and nobody deletes from it.
    await expect(appConn.pool.query('SELECT 1 FROM platform_shifts')).rejects.toThrow(/permission/);
    await expect(platformConn.pool.query('DELETE FROM platform_shifts')).rejects.toThrow(
      /permission/,
    );
    expect(
      (
        await q<{ action: string }>(
          "SELECT DISTINCT action FROM platform_audit_log WHERE action LIKE 'shift.%' ORDER BY 1",
        )
      ).map((r) => r.action),
    ).toEqual([
      'shift.break_end',
      'shift.break_start',
      'shift.end',
      'shift.force_end',
      'shift.start',
    ]);
    // Disabling needs a fresh code; it also closes the account's sessions.
    const cleanup = await call(
      'POST',
      '/api/v1/platform/staff/shift.viewer/disable',
      await platformToken(),
      { reason: 'sinov tugadi' },
    );
    expect(cleanup.statusCode, cleanup.payload).toBe(200);
  });

  it('roles: a viewer only reads, the support desk does support work, the rest is superadmin-only', async () => {
    const token = await platformToken();
    const hire = async (login: string, role?: string) => {
      const res = await call('POST', '/api/v1/platform/staff', token, {
        login,
        name: login,
        reason: 'rol sinovi',
        ...(role ? { role } : {}),
      });
      expect(res.statusCode, res.payload).toBe(201);
      const creds = json<{ password: string; totpSecret: string }>(res);
      tick();
      const signIn = await platformLogin({
        login,
        password: creds.password,
        code: totpCodeForStep(creds.totpSecret, totpStepAt(nowMs)),
      });
      expect(signIn.statusCode, signIn.payload).toBe(200);
      return json<{ accessToken: string; admin: { role: string } }>(signIn);
    };
    // Without a role a new account gets the least power.
    const viewer = await hire('role.viewer');
    expect(viewer.admin.role).toBe('viewer');
    const support = await hire('role.support', 'support');
    expect(support.admin.role).toBe('support');
    expect(
      (
        await call('POST', '/api/v1/platform/staff', token, {
          login: 'role.bad',
          name: 'x',
          role: 'root',
          reason: 'notoʻgʻri rol',
        })
      ).statusCode,
    ).toBe(400);

    const denied = async (who: string, method: 'GET' | 'POST', url: string, body?: object) => {
      const res = await call(method, url, who, body as Record<string, unknown> | undefined);
      expect(res.statusCode, `${method} ${url}: ${res.payload}`).toBe(403);
      expect(json<{ code: string }>(res).code).toBe('ROLE_FORBIDDEN');
    };
    const reason = { reason: 'rol sinovi' };
    const note = { text: 'rol sinovi yozuvi' };

    // Viewer: every screen opens, nothing changes.
    for (const url of ['overview', 'organizations', 'users', 'staff', 'settings', 'audit']) {
      const res = await call('GET', `/api/v1/platform/${url}`, viewer.accessToken);
      expect(res.statusCode, url).toBe(200);
    }
    expect(
      json<{ admin: { role: string } }>(
        await call('GET', '/api/v1/platform/me', viewer.accessToken),
      ).admin.role,
    ).toBe('viewer');
    await denied(viewer.accessToken, 'POST', `/api/v1/platform/organizations/${orgA}/notes`, note);
    await denied(
      viewer.accessToken,
      'POST',
      `/api/v1/platform/organizations/${orgA}/block`,
      reason,
    );
    await denied(viewer.accessToken, 'POST', '/api/v1/platform/staff/role.support/disable', reason);

    // Support desk: notes and a user's password, but no organization, staff or settings power.
    expect(
      (
        await call(
          'POST',
          `/api/v1/platform/organizations/${orgA}/notes`,
          support.accessToken,
          note,
        )
      ).statusCode,
    ).toBe(201);
    const resetUser = await call(
      'POST',
      `/api/v1/platform/organizations/${orgA}/users/${ownerA}/reset-password`,
      support.accessToken,
      reason,
    );
    expect(resetUser.statusCode, resetUser.payload).toBe(200);
    // Put the owner's password back for the tests that follow.
    await q('UPDATE cloud_login_identities SET password_hash = $2 WHERE user_id = $1', [
      ownerA,
      await argon2.hash(ownerPassword),
    ]);
    await denied(
      support.accessToken,
      'POST',
      `/api/v1/platform/organizations/${orgA}/block`,
      reason,
    );
    await denied(
      support.accessToken,
      'POST',
      `/api/v1/platform/organizations/${orgA}/enter`,
      reason,
    );
    await denied(support.accessToken, 'POST', '/api/v1/platform/organizations', { name: 'x' });
    await denied(support.accessToken, 'POST', '/api/v1/platform/staff', {
      login: 'role.self.made',
      name: 'x',
      role: 'superadmin',
      reason: 'oʻzimga huquq',
    });
    await denied(support.accessToken, 'POST', '/api/v1/platform/staff/role.viewer/role', {
      role: 'superadmin',
      reason: 'oʻzimga huquq',
    });
    await denied(support.accessToken, 'POST', '/api/v1/platform/settings', {
      key: 'identity.code.ttl_sec',
      value: 600,
      reason: 'rol sinovi',
    });

    // A superadmin changes a role: the open session ends, the new role works after sign-in.
    const promoted = await call('POST', '/api/v1/platform/staff/role.viewer/role', token, {
      role: 'support',
      reason: 'aloqa markaziga oʻtdi',
    });
    expect(promoted.statusCode, promoted.payload).toBe(200);
    expect((await call('GET', '/api/v1/platform/me', viewer.accessToken)).statusCode).toBe(401);
    expect(
      (await call('POST', '/api/v1/platform/staff/root/role', token, { role: 'viewer', ...reason }))
        .statusCode,
    ).toBe(409);

    const journal = await q<{ action: string; admin_login: string }>(
      `SELECT action, admin_login FROM platform_audit_log
        WHERE action IN ('auth.role_denied', 'platform_admin.role')
          AND admin_login <> 'shift.viewer'
        ORDER BY created_at_ms, id`,
    );
    expect(journal.filter((j) => j.action === 'auth.role_denied').length).toBe(9);
    expect(journal.at(-1)).toMatchObject({ action: 'platform_admin.role', admin_login: 'root' });
    for (const login of ['role.viewer', 'role.support']) {
      await call('POST', `/api/v1/platform/staff/${login}/disable`, token, { reason: 'tozalash' });
    }
  });

  it('five wrong attempts lock the superadmin for 15 minutes; `superadmin reset` replaces everything', async () => {
    tick();
    for (let i = 0; i < 4; i += 1) {
      expect(
        (await platformLogin({ login: 'root', password: 'wrong', code: code() })).statusCode,
      ).toBe(401);
    }
    expect(
      (await platformLogin({ login: 'root', password: 'wrong', code: code() })).statusCode,
    ).toBe(401);
    const locked = await platformLogin({ login: 'root', password: adminPassword, code: code() });
    expect(locked.statusCode).toBe(429);

    const live = await platformConn.pool.query<{ id: string }>(
      `SELECT id FROM platform_sessions WHERE revoked_at_ms IS NULL`,
    );
    const lines: string[] = [];
    await runSuperadminCommand(
      'reset',
      { login: 'root' },
      { pool: platformConn.pool, platformSecret, nowMs, log: (l) => lines.push(l) },
    );
    const text = lines.join('\n');
    const newPassword = /password\s+: (\S+)/.exec(text)?.[1] ?? '';
    const newSecret = /authenticator secret: (\S+)/.exec(text)?.[1] ?? '';
    expect(newPassword.length).toBeGreaterThanOrEqual(20);
    expect(text).toContain('otpauth://totp/');
    // Old credentials are dead, old sessions are closed, the lock is lifted.
    expect(live.rows.length).toBeGreaterThan(0);
    const stillLive = await platformConn.pool.query(
      `SELECT 1 FROM platform_sessions WHERE revoked_at_ms IS NULL`,
    );
    expect(stillLive.rowCount).toBe(0);
    tick();
    expect(
      (await platformLogin({ login: 'root', password: adminPassword, code: code() })).statusCode,
    ).toBe(401);
    tick();
    const ok = await platformLogin({
      login: 'root',
      password: newPassword,
      code: totpCodeForStep(newSecret, totpStepAt(nowMs)),
    });
    expect(ok.statusCode, ok.payload).toBe(200);

    await runSuperadminCommand(
      'disable',
      { login: 'root' },
      { pool: platformConn.pool, platformSecret, nowMs, log: () => undefined },
    );
    const token = json<{ accessToken: string }>(ok).accessToken;
    expect((await call('GET', '/api/v1/platform/me', token)).statusCode).toBe(401);
  });
});
