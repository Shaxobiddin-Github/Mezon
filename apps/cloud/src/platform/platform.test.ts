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
    type View = { key: string; value: unknown; source: string; ownValue: unknown };
    const views = json<{ settings: View[] }>(list).settings;
    expect(views.find((v) => v.key === 'licence.online_kinds')).toMatchObject({
      value: [],
      source: 'default',
    });

    // A platform-only setting changes from the panel (it needed the CLI before), with a reason.
    const noReason = await call('POST', '/api/v1/platform/settings/licence.online_kinds', token, {
      scope: { kind: 'platform' },
      value: ['alcohol'],
    });
    expect(noReason.statusCode).toBe(400);
    const bad = await call('POST', '/api/v1/platform/settings/licence.online_kinds', token, {
      scope: { kind: 'platform' },
      value: 'alcohol',
      reason: 'Hududda ruxsat berildi',
    });
    expect(json<{ code: string }>(bad).code).toBe('SETTING_INVALID_VALUE');
    const set = await call('POST', '/api/v1/platform/settings/licence.online_kinds', token, {
      scope: { kind: 'platform' },
      value: ['alcohol'],
      reason: 'Hududda ruxsat berildi',
    });
    expect(set.statusCode, set.payload).toBe(200);
    const after = json<{ settings: View[] }>(await call('GET', '/api/v1/platform/settings', token));
    expect(after.settings.find((v) => v.key === 'licence.online_kinds')).toMatchObject({
      value: ['alcohol'],
      source: 'platform',
      ownValue: ['alcohol'],
    });
    // An organization's own override, seen and removed.
    expect(
      (
        await call('POST', '/api/v1/platform/settings/booking.slot_step_min', token, {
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
      ownValue: 30,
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
