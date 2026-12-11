import {
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from '../config.js';
import type { LoginCodeMessage, LoginCodeSender } from '../identity/code-sender.js';
import { buildCloudServer } from '../server.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call */
type Json = Record<string, any>;

class RecordingSender implements LoginCodeSender {
  readonly channel = 'sms' as const;
  last = '';

  send(message: LoginCodeMessage): Promise<void> {
    this.last = message.code;
    return Promise.resolve();
  }
}

describePg('@mezon/cloud - addresses and landmarks on PostgreSQL (specification 15.2)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_400_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  // Seeded by the migrations: Uzbekistan → Samarqand viloyati → Kattaqo'rg'on shahri.
  const COUNTRY = '01940000-0000-7000-8000-000000000001';
  const PROVINCE = '01940000-0000-7000-8000-000000000002';
  const CITY = '01940000-0000-7000-8000-000000000003';
  let deviceSeq = 0;

  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    token: string | null,
    payload?: unknown,
  ) => {
    const res = await server.inject({
      method,
      url: `/api/v1${url}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload: payload as object | undefined,
    });
    return { status: res.statusCode, body: (res.payload ? JSON.parse(res.payload) : {}) as Json };
  };

  const signIn = async (phone: string) => {
    now += 120_000n;
    const deviceId = `device-${String((deviceSeq += 1)).padStart(12, '0')}`;
    const asked = await call('POST', '/account/login/code', null, { phone, deviceId });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const verified = await call('POST', '/account/login/verify', null, {
      challengeId: asked.body.challengeId,
      code: sender.last,
      deviceId,
      platform: 'android',
    });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    return {
      token: verified.body.tokens.accessToken as string,
      accountId: verified.body.account.id as string,
    };
  };

  const setSetting = async (key: string, value: unknown, regionId: string | null = null) => {
    await adminConn.pool.query(
      `INSERT INTO platform_settings (id, created_at_ms, updated_at_ms, key, scope_kind, scope_id,
              value_json, effective_from_ms, changed_by, changed_by_name)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $2, 'test', 'test')`,
      [
        idGen.nextId(),
        (now - 1000n).toString(),
        key,
        regionId ? 'region' : 'platform',
        regionId,
        JSON.stringify(value),
      ],
    );
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-addresses-app-password-12345678';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    server = await buildCloudServer({
      config: loadCloudConfig({
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: 'test-jwt-secret-that-is-long-enough-123456',
        NODE_ENV: 'test',
      }),
      conn: appConn,
      idGen,
      clock,
      loginCodeSender: sender,
      identityPolicy: { codeRequestsPerMinutePerIp: 1000, verifyRequestsPerMinutePerIp: 1000 },
      settingsCacheTtlMs: 0,
    });
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('is switched off after the migration', async () => {
    const a = await signIn('901100001');
    expect((await call('GET', '/addresses/saved', a.token)).status).toBe(404);
    expect((await call('GET', `/addresses/search?q=bozor&regionId=${CITY}`, a.token)).status).toBe(
      404,
    );
  });

  it('keeps saved addresses per account, with one default, and archives instead of deleting', async () => {
    await setSetting('addresses.saved.enabled', true);
    const a = await signIn('901100002');
    const b = await signIn('901100003');
    const body = { regionId: CITY, addressText: "Mustaqillik ko'chasi 12", landmarkText: 'Bozor' };

    const home = await call('POST', '/addresses/saved', a.token, { ...body, label: 'Uy' });
    expect(home.status, JSON.stringify(home.body)).toBe(200);
    expect(home.body.address.isDefault).toBe(true);
    const work = await call('POST', '/addresses/saved', a.token, {
      ...body,
      label: 'Ish',
      isDefault: true,
    });
    expect(work.body.address.isDefault).toBe(true);

    const listA = await call('GET', '/addresses/saved', a.token);
    expect(listA.body.addresses.map((x: Json) => [x.label, x.isDefault])).toEqual([
      ['Ish', true],
      ['Uy', false],
    ]);
    expect((await call('GET', '/addresses/saved', b.token)).body.addresses).toEqual([]);
    expect(
      (await call('PUT', `/addresses/saved/${home.body.address.id}`, b.token, body)).status,
    ).toBe(404);
    expect((await call('DELETE', `/addresses/saved/${home.body.address.id}`, b.token)).status).toBe(
      404,
    );

    // Row level security, not only the service: the runtime role sees nothing without an
    // account context and cannot remove a row at all.
    expect((await appConn.pool.query('SELECT id FROM customer_addresses')).rows).toHaveLength(0);
    await expect(appConn.pool.query('DELETE FROM customer_addresses')).rejects.toThrow(
      /permission denied/,
    );

    expect((await call('DELETE', `/addresses/saved/${work.body.address.id}`, a.token)).status).toBe(
      200,
    );
    const left = await call('GET', '/addresses/saved', a.token);
    expect(left.body.addresses.map((x: Json) => [x.label, x.isDefault])).toEqual([['Uy', true]]);
    const kept = await adminConn.pool.query(
      'SELECT count(*)::int AS n FROM customer_addresses WHERE account_id = $1',
      [a.accountId],
    );
    expect(kept.rows[0].n).toBe(2);

    expect(
      (
        await call('POST', '/addresses/saved', a.token, {
          ...body,
          regionId: idGen.nextId(),
        })
      ).body.code,
    ).toBe('REGION_NOT_FOUND');
  });

  it('searches landmarks of the region tree in any spelling', async () => {
    await setSetting('addresses.landmarks.enabled', true, PROVINCE);
    const customer = await signIn('901100004');
    const staff = await signIn('901100005');
    await adminConn.pool.query(
      `INSERT INTO account_memberships (id, created_at_ms, updated_at_ms, account_id, kind, region_id)
       VALUES ($1, $2, $2, $3, 'platform_staff', $4)`,
      [idGen.nextId(), now.toString(), staff.accountId, CITY],
    );

    const denied = await call('POST', '/addresses/landmarks', customer.token, {
      regionId: CITY,
      name: { 'uz-Latn': 'Eski bozor' },
    });
    expect(denied.status).toBe(403);
    // Staff of the city may not write into the whole province.
    expect(
      (
        await call('POST', '/addresses/landmarks', staff.token, {
          regionId: PROVINCE,
          name: { 'uz-Latn': 'Viloyat hokimligi' },
        })
      ).status,
    ).toBe(403);

    const bazaar = await call('POST', '/addresses/landmarks', staff.token, {
      regionId: CITY,
      name: { 'uz-Latn': 'Eski bozor', 'uz-Cyrl': 'Эски бозор' },
      aliases: ['Старый рынок'],
      kind: 'bazaar',
      location: { lat: 39.9, lon: 66.26 },
    });
    expect(bazaar.status, JSON.stringify(bazaar.body)).toBe(200);
    await call('POST', '/addresses/landmarks', staff.token, {
      regionId: CITY,
      name: { 'uz-Latn': "Kattaqo'rg'on temir yo'l vokzali" },
      kind: 'station',
    });

    const search = async (q: string, regionId: string) => {
      const res = await call(
        'GET',
        `/addresses/search?q=${encodeURIComponent(q)}&regionId=${regionId}`,
        customer.token,
      );
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.landmarks.map((l: Json) => l.name['uz-Latn']);
    };
    for (const q of ['eski bozor', 'Эски бозор', 'эски базар', 'старый рынок', 'ESKI']) {
      expect(await search(q, CITY), q).toEqual(['Eski bozor']);
    }
    expect(await search('каттакурган вокзал', CITY)).toEqual(["Kattaqo'rg'on temir yo'l vokzali"]);
    // From the province above the city the same landmarks are found.
    expect(await search('bozor', PROVINCE)).toEqual(['Eski bozor']);
    expect(await search('yoq narsa', CITY)).toEqual([]);
    // The country is not switched on.
    expect(
      (await call('GET', `/addresses/search?q=bozor&regionId=${COUNTRY}`, customer.token)).status,
    ).toBe(404);

    const hidden = await call(
      'PUT',
      `/addresses/landmarks/${bazaar.body.landmark.id}`,
      staff.token,
      {
        regionId: CITY,
        name: { 'uz-Latn': 'Eski bozor' },
        status: 'hidden',
      },
    );
    expect(hidden.status).toBe(200);
    expect(await search('eski bozor', CITY)).toEqual([]);
    await expect(appConn.pool.query('DELETE FROM region_landmarks')).rejects.toThrow(
      /permission denied/,
    );
  });
});
