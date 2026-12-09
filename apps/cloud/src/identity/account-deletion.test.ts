import {
  AccountDeletionStore,
  CloudSettingsStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from '../config.js';
import { buildCloudServer } from '../server.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  ACCOUNT_DELETION_SETTINGS,
  type AccountDataParticipant,
  AccountDeletionService,
} from './account-deletion-service.js';
import type { LoginCodeMessage, LoginCodeSender } from './code-sender.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;
const DAY_SEC = 86_400;

class RecordingSender implements LoginCodeSender {
  readonly channel = 'sms' as const;
  readonly sent: LoginCodeMessage[] = [];
  send(message: LoginCodeMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
  lastCode(): string {
    const last = this.sent[this.sent.length - 1];
    if (!last) throw new Error('No code was sent');
    return last.code;
  }
}

interface Json {
  [key: string]: unknown;
}

describePg('@mezon/cloud - delete my account, export my data (specification 12.15)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_800_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const advance = (sec: number) => {
    now += BigInt(sec) * 1000n;
  };
  let deviceSeq = 0;
  const newDevice = () => `device-${String((deviceSeq += 1)).padStart(12, '0')}`;

  const call = async (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    token?: string,
    payload?: Json,
  ) => {
    const res = await server.inject({
      method,
      url: `/api/v1/account${url}`,
      ...(payload ? { payload } : {}),
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });
    return { status: res.statusCode, headers: res.headers, body: JSON.parse(res.payload) as Json };
  };

  const signIn = async (phone: string) => {
    const deviceId = newDevice();
    const asked = await call('POST', '/login/code', undefined, { phone, deviceId });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const verified = await call('POST', '/login/verify', undefined, {
      challengeId: asked.body.challengeId,
      code: sender.lastCode(),
      deviceId,
      platform: 'android',
      deviceName: 'Test phone',
    });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    // The resend limit is per phone; the next sign-in of the same number is a while later.
    advance(120);
    return {
      token: (verified.body.tokens as { accessToken: string }).accessToken,
      accountId: (verified.body.account as { id: UuidV7 }).id,
      isNew: verified.body.isNewAccount as boolean,
    };
  };

  /** The job, with whatever modules a test wants to take part. */
  const job = (participants: AccountDataParticipant[] = []) =>
    new AccountDeletionService({
      store: new AccountDeletionStore(appConn.pool),
      settings,
      participants,
      idGen,
      clock,
      placeholderPhone: () => '+999000000000001',
    });

  const accountRow = async (accountId: string) => {
    const res = await adminConn.pool.query<{
      phone: string;
      display_name: string | null;
      status: string;
    }>(`SELECT phone, display_name, status FROM accounts WHERE id = $1`, [accountId]);
    return res.rows[0];
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-deletion-app-password-12345678';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    settings = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock,
      secretBox: null,
      cacheTtlMs: 0,
    });
    server = await buildCloudServer({
      config: loadCloudConfig({
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: 'test-jwt-secret-that-is-long-enough-123456',
        NODE_ENV: 'test',
      }),
      conn: appConn,
      idGen,
      clock,
      // The tests change settings through their own service; the server must see them at once.
      settingsCacheTtlMs: 0,
      loginCodeSender: sender,
      identityPolicy: { codeRequestsPerMinutePerIp: 1000, verifyRequestsPerMinutePerIp: 1000 },
    });
  }, 180_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('needs a signed-in person', async () => {
    expect((await call('GET', '/deletion')).status).toBe(401);
    expect((await call('GET', '/export')).status).toBe(401);
    expect(
      (
        await call('POST', '/deletion', undefined, {
          confirmPhone: '+998901000001',
          platform: 'web',
        })
      ).status,
    ).toBe(401);
  });

  it('exports the person’s own data as a file, without tokens or network addresses', async () => {
    const me = await signIn('+998901000001');
    const res = await call('GET', '/export', me.token);
    expect(res.status).toBe(200);
    expect(String(res.headers['content-disposition'])).toContain('attachment');
    expect(res.body.formatVersion).toBe(1);
    expect((res.body.account as Json).phone).toBe('+998901000001');
    expect((res.body.memberships as Json[]).map((m) => m.kind)).toEqual(['customer']);
    expect((res.body.sessions as Json[])[0]).toMatchObject({
      platform: 'android',
      deviceName: 'Test phone',
    });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/token|hash|"ip"|userAgent/i);
  });

  it('asks for the number again, then waits the configured time before erasing', async () => {
    const me = await signIn('+998901000002');
    const before = await call('GET', '/deletion', me.token);
    expect(before.body).toEqual({ request: null, blockers: [], coolingDays: 30 });

    const wrong = await call('POST', '/deletion', me.token, {
      confirmPhone: '+998901000009',
      platform: 'android',
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('PHONE_MISMATCH');

    const asked = await call('POST', '/deletion', me.token, {
      confirmPhone: '90 100 00 02',
      platform: 'android',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(Number(asked.body.executeAfterMs) - Number(asked.body.requestedAtMs)).toBe(
      30 * DAY_SEC * 1000,
    );
    // Asking signs the person out everywhere.
    expect((await call('GET', '/me', me.token)).status).toBe(401);

    // Nothing is erased while the waiting time runs.
    advance(29 * DAY_SEC);
    expect(await job().runDue()).toEqual({ erased: 0, failed: 0 });
    expect((await accountRow(me.accountId))?.phone).toBe('+998901000002');

    advance(2 * DAY_SEC);
    expect(await job().runDue()).toEqual({ erased: 1, failed: 0 });
    expect(await accountRow(me.accountId)).toEqual({
      phone: '+999000000000001',
      display_name: null,
      status: 'archived',
    });
    const left = await adminConn.pool.query<{ n: string | bigint }>(
      `SELECT (SELECT count(*) FROM account_phone_history WHERE account_id = $1 AND phone LIKE '+9989%')
            + (SELECT count(*) FROM account_sessions WHERE account_id = $1 AND (revoked_at_ms IS NULL OR ip <> '-' OR device_name IS NOT NULL))
            + (SELECT count(*) FROM account_memberships WHERE account_id = $1 AND status <> 'blocked')
            + (SELECT count(*) FROM account_login_codes WHERE phone = '+998901000002') AS n`,
      [me.accountId],
    );
    expect(Number(left.rows[0]?.n)).toBe(0);
    // The row that says it was asked for and done stays.
    const kept = await adminConn.pool.query<{ executed: boolean }>(
      `SELECT executed_at_ms IS NOT NULL AS executed FROM account_deletion_requests WHERE account_id = $1`,
      [me.accountId],
    );
    expect(kept.rows).toEqual([{ executed: true }]);
    // A second run finds nothing to do.
    expect(await job().runDue()).toEqual({ erased: 0, failed: 0 });

    // The number is free again: signing in with it opens a new, empty account.
    const again = await signIn('+998901000002');
    expect(again.isNew).toBe(true);
    expect(again.accountId).not.toBe(me.accountId);
  });

  it('the person can change their mind before the date', async () => {
    const me = await signIn('+998901000003');
    await call('POST', '/deletion', me.token, { confirmPhone: '+998901000003', platform: 'web' });
    advance(10 * DAY_SEC);

    const back = await signIn('+998901000003');
    expect(back.accountId).toBe(me.accountId);
    const pending = await call('GET', '/deletion', back.token);
    expect(pending.body.request).not.toBeNull();
    // Asking again does not move the date.
    const repeat = await call('POST', '/deletion', back.token, {
      confirmPhone: '+998901000003',
      platform: 'web',
    });
    expect(repeat.body.executeAfterMs).toBe((pending.body.request as Json).executeAfterMs);

    const restored = await signIn('+998901000003');
    expect((await call('DELETE', '/deletion', restored.token)).status).toBe(200);
    expect((await call('DELETE', '/deletion', restored.token)).status).toBe(404);
    advance(40 * DAY_SEC);
    expect(await job().runDue()).toEqual({ erased: 0, failed: 0 });
    expect((await accountRow(me.accountId))?.status).toBe('active');
  });

  it('the waiting time is a setting', async () => {
    await settings.set({
      key: ACCOUNT_DELETION_SETTINGS.coolingDays.key,
      scope: { kind: 'platform', id: null },
      value: 7,
      actor: { id: 'test', name: 'test' },
      note: null,
      urgent: true,
    });
    const me = await signIn('+998901000004');
    const asked = await call('POST', '/deletion', me.token, {
      confirmPhone: '+998901000004',
      platform: 'ios',
    });
    expect(Number(asked.body.executeAfterMs) - Number(asked.body.requestedAtMs)).toBe(
      7 * DAY_SEC * 1000,
    );
    advance(8 * DAY_SEC);
    expect(await job().runDue()).toEqual({ erased: 1, failed: 0 });
  });

  it('an organization owner hands the organization over first', async () => {
    const me = await signIn('+998901000005');
    await adminConn.pool.query(
      `INSERT INTO account_memberships (id, created_at_ms, updated_at_ms, account_id, kind, organization_id)
       VALUES ($1, $2, $2, $3, 'org_owner', $4)`,
      [idGen.nextId(), now, me.accountId, idGen.nextId()],
    );
    const status = await call('GET', '/deletion', me.token);
    expect(status.body.blockers).toEqual([{ code: 'organization_owner', count: 1 }]);
    const refused = await call('POST', '/deletion', me.token, {
      confirmPhone: '+998901000005',
      platform: 'web',
    });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('DELETION_BLOCKED');
    expect(refused.body.blockers).toEqual([{ code: 'organization_owner', count: 1 }]);
    expect((await call('GET', '/me', me.token)).status).toBe(200);
  });

  it('modules take part: they can hold a deletion back, erase their own data, and a failure is retried', async () => {
    const me = await signIn('+998901000006');
    await call('POST', '/deletion', me.token, { confirmPhone: '+998901000006', platform: 'web' });
    advance(8 * DAY_SEC);

    const erasedBy: string[] = [];
    let openOrders = 1;
    let broken = true;
    const orders: AccountDataParticipant = {
      key: 'orders',
      blockers: () =>
        Promise.resolve(openOrders > 0 ? [{ code: 'active_order', count: openOrders }] : []),
      erase: (accountId) => {
        if (broken) return Promise.reject(new Error('orders database is away'));
        erasedBy.push(accountId);
        return Promise.resolve();
      },
    };
    // An order opened during the waiting time holds the deletion back.
    expect(await job([orders]).runDue()).toEqual({ erased: 0, failed: 0 });
    openOrders = 0;
    // A module that fails leaves the account untouched; the next run tries again.
    expect(await job([orders]).runDue()).toEqual({ erased: 0, failed: 1 });
    expect((await accountRow(me.accountId))?.status).toBe('active');
    broken = false;
    expect(await job([orders]).runDue()).toEqual({ erased: 1, failed: 0 });
    expect(erasedBy).toEqual([me.accountId]);
    expect((await accountRow(me.accountId))?.status).toBe('archived');
  });

  it('the application role cannot list other people’s requests', async () => {
    const res = await appConn.pool.query(`SELECT id FROM account_deletion_requests`);
    expect(res.rows).toEqual([]);
  });
});
