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
import { buildCloudServer } from '../server.js';
import type { LoginCodeMessage, LoginCodeSender } from './code-sender.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

/** Stands in for an SMS provider: remembers what it was asked to send. */
class RecordingSender implements LoginCodeSender {
  readonly channel = 'sms' as const;
  readonly sent: LoginCodeMessage[] = [];

  send(message: LoginCodeMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  lastCode(): string {
    const last = this.sent[this.sent.length - 1];
    if (!last) {
      throw new Error('No code was sent');
    }
    return last.code;
  }
}

interface Json {
  [key: string]: unknown;
}

describePg('@mezon/cloud - unified account: phone + code sign-in (phase 0)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_795_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const advance = (sec: number) => {
    now += BigInt(sec) * 1000n;
  };
  let deviceSeq = 0;
  const newDevice = () => `device-${String((deviceSeq += 1)).padStart(12, '0')}`;

  const post = async (url: string, payload: Json, token?: string) => {
    const res = await server.inject({
      method: 'POST',
      url: `/api/v1/account${url}`,
      payload,
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });
    return { status: res.statusCode, body: JSON.parse(res.payload) as Json };
  };
  const get = async (url: string, token: string) => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/v1/account${url}`,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.statusCode, body: JSON.parse(res.payload) as Json };
  };

  /** Full sign-in of one phone on a fresh device. */
  const signIn = async (phone: string, deviceId = newDevice()) => {
    const asked = await post('/login/code', { phone, deviceId });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const verified = await post('/login/verify', {
      challengeId: asked.body.challengeId,
      code: sender.lastCode(),
      deviceId,
      platform: 'android',
      deviceName: 'Test phone',
    });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    const tokens = verified.body.tokens as { accessToken: string; refreshToken: string };
    return { ...verified.body, ...tokens, deviceId } as Json & {
      accessToken: string;
      refreshToken: string;
      deviceId: string;
    };
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-identity-app-password-12345678';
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
    });
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('opens a customer account on the first sign-in and returns it on the next', async () => {
    const first = await signIn('90 100-00-01');
    expect(first.isNewAccount).toBe(true);
    const account = first.account as Json;
    expect(account.phone).toBe('+998901000001');
    const memberships = first.memberships as Json[];
    expect(memberships.map((m) => m.kind)).toEqual(['customer']);
    // The code itself never leaves through the API when a real channel is used.
    expect(JSON.stringify(first)).not.toContain(sender.lastCode());

    advance(120);
    const second = await signIn('+998901000001');
    expect(second.isNewAccount).toBe(false);
    expect((second.account as Json).id).toBe(account.id);

    const me = await get('/me', second.accessToken);
    expect(me.status).toBe(200);
    expect((me.body.account as Json).id).toBe(account.id);
    expect(me.body.activeMembershipId).toBe(memberships[0]?.id);
  });

  it('refuses a wrong code, then locks the challenge after too many guesses', async () => {
    const deviceId = newDevice();
    const asked = await post('/login/code', { phone: '901000002', deviceId });
    const real = sender.lastCode();
    const wrong = real === '000000' ? '111111' : '000000';
    const attempt = (code: string) =>
      post('/login/verify', {
        challengeId: asked.body.challengeId,
        code,
        deviceId,
        platform: 'web',
      });
    for (let i = 0; i < 4; i += 1) {
      const res = await attempt(wrong);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('CODE_INVALID');
    }
    expect((await attempt(wrong)).body.code).toBe('CODE_ATTEMPTS_EXCEEDED');
    // Even the right code is useless now.
    const late = await attempt(real);
    expect(late.status).toBe(429);
    expect(late.body.code).toBe('CODE_ATTEMPTS_EXCEEDED');
  });

  it('accepts a code once, only before it expires and only on the device that asked', async () => {
    const deviceId = newDevice();
    const asked = await post('/login/code', { phone: '901000003', deviceId });
    const code = sender.lastCode();
    const verify = (device: string) =>
      post('/login/verify', {
        challengeId: asked.body.challengeId,
        code,
        deviceId: device,
        platform: 'web',
      });
    expect((await verify(newDevice())).body.code).toBe('CODE_INVALID');
    expect((await verify(deviceId)).status).toBe(200);
    expect((await verify(deviceId)).body.code).toBe('CODE_EXPIRED');

    advance(120);
    const again = await post('/login/code', { phone: '901000003', deviceId });
    expect(again.status).toBe(200);
    advance(301);
    const expired = await post('/login/verify', {
      challengeId: again.body.challengeId,
      code: sender.lastCode(),
      deviceId,
      platform: 'web',
    });
    expect(expired.body.code).toBe('CODE_EXPIRED');
  });

  it('limits how often one phone can ask for a code', async () => {
    advance(7200);
    const phone = '901000004';
    const ask = () => post('/login/code', { phone, deviceId: newDevice() });
    expect((await ask()).status).toBe(200);
    // Too soon after the previous one.
    const soon = await ask();
    expect(soon.status).toBe(429);
    expect(soon.body.code).toBe('CODE_RATE_LIMITED');
    expect(soon.body.retryAfterSec).toBe(60);
    advance(61);
    expect((await ask()).status).toBe(200);
    advance(61);
    expect((await ask()).status).toBe(200);
    advance(61);
    // Fourth within the hour.
    expect((await ask()).status).toBe(429);
    const sentToPhone = sender.sent.filter((m) => m.phone === '+998901000004').length;
    expect(sentToPhone).toBe(3);
  });

  it('refuses phones outside the opened country codes without sending anything', async () => {
    const before = sender.sent.length;
    const res = await post('/login/code', { phone: '+7 912 345-67-89', deviceId: newDevice() });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PHONE_NOT_ALLOWED');
    expect(sender.sent.length).toBe(before);
  });

  it('rotates the refresh secret and closes the session when an old one comes back', async () => {
    advance(7200);
    const s = await signIn('901000005');
    const r1 = await post('/session/refresh', { refreshToken: s.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(s.refreshToken);
    expect((await get('/me', r1.body.accessToken as string)).status).toBe(200);

    // The replaced secret is presented again: treated as theft.
    const replay = await post('/session/refresh', { refreshToken: s.refreshToken });
    expect(replay.status).toBe(401);
    expect((await get('/me', r1.body.accessToken as string)).status).toBe(401);
    const dead = await post('/session/refresh', { refreshToken: r1.body.refreshToken });
    expect(dead.status).toBe(401);
  });

  it('lists sessions and closes all the others at once (lost phone)', async () => {
    advance(7200);
    const phone = '901000006';
    const a = await signIn(phone);
    advance(120);
    const b = await signIn(phone);

    const list = await get('/sessions', b.accessToken);
    const sessions = list.body.sessions as Json[];
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((x) => x.current)).toHaveLength(1);

    const closed = await post('/sessions/close', { keepCurrent: true }, b.accessToken);
    expect(closed.body.closed).toBe(1);
    // The other device is out immediately, not when its access token runs out.
    expect((await get('/me', a.accessToken)).status).toBe(401);
    expect((await get('/me', b.accessToken)).status).toBe(200);

    expect((await post('/session/logout', {}, b.accessToken)).status).toBe(200);
    expect((await get('/me', b.accessToken)).status).toBe(401);
  });

  it('keeps accounts apart and rejects cabinet tokens and garbage', async () => {
    advance(7200);
    const a = await signIn('901000007');
    advance(1);
    const b = await signIn('901000008');
    const foreign = (b.memberships as Json[])[0]?.id;
    const res = await post('/membership/select', { membershipId: foreign }, a.accessToken);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MEMBERSHIP_NOT_ACTIVE');

    expect((await get('/me', 'not-a-token')).status).toBe(401);
    const noHeader = await server.inject({ method: 'GET', url: '/api/v1/account/me' });
    expect(noHeader.statusCode).toBe(401);
    // An account token is not a cabinet token.
    const cabinet = await server.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${a.accessToken}` },
    });
    expect(cabinet.statusCode).toBe(401);
  });

  it('asks an organization owner for the second factor before entering that role', async () => {
    advance(7200);
    const s = await signIn('901000009');
    const accountId = (s.account as Json).id as string;
    const orgId = idGen.nextId();
    const ownerMembership = idGen.nextId();
    await adminConn.pool.query(
      `INSERT INTO account_memberships (id, created_at_ms, updated_at_ms, account_id, kind, organization_id)
       VALUES ($1, $2, $2, $3, 'org_owner', $4)`,
      [ownerMembership, now.toString(), accountId, orgId],
    );
    const res = await post('/membership/select', { membershipId: ownerMembership }, s.accessToken);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('second_factor_required');

    const me = await get('/me', s.accessToken);
    const kinds = (me.body.memberships as Json[]).map((m) => [m.kind, m.requiresSecondFactor]);
    expect(kinds).toEqual([
      ['customer', false],
      ['org_owner', true],
    ]);
    // Still acting as a customer.
    expect(me.body.activeMembershipId).not.toBe(ownerMembership);

    // With two roles the next sign-in does not pick one silently.
    advance(120);
    const again = await signIn('901000009');
    const meAgain = await get('/me', again.accessToken);
    expect(meAgain.body.activeMembershipId).toBeNull();
  });

  it('updates the profile', async () => {
    advance(7200);
    const s = await signIn('901000010');
    const res = await server.inject({
      method: 'PATCH',
      url: '/api/v1/account/profile',
      headers: { authorization: `Bearer ${s.accessToken}` },
      payload: { displayName: 'Suxrob', locale: 'ru' },
    });
    expect(res.statusCode).toBe(200);
    const account = (JSON.parse(res.payload) as Json).account as Json;
    expect([account.displayName, account.locale]).toEqual(['Suxrob', 'ru']);
  });
});

describe('@mezon/cloud - identity configuration', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    JWT_SECRET: 'test-jwt-secret-that-is-long-enough-123456',
  };

  it('is off unless a channel is configured', () => {
    expect(loadCloudConfig(base).identityCodeChannel).toBe('off');
  });

  it('refuses on-screen codes in production without an explicit acknowledgement', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      CORS_ORIGINS: 'https://example.test',
      IDENTITY_CODE_CHANNEL: 'test',
    };
    expect(() => loadCloudConfig(prod)).toThrow(/IDENTITY_TEST_CODES_ACK/);
    expect(
      loadCloudConfig({ ...prod, IDENTITY_TEST_CODES_ACK: 'staging-only' }).identityCodeChannel,
    ).toBe('test');
  });
});
