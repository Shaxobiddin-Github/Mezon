import {
  CloudEventStore,
  CloudSettingsStore,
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
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { EVENT_SETTINGS, EventRecorder, PLATFORM_EVENTS } from './events.js';
import { APP_VERSION_SETTINGS, MODULE_SETTINGS, compareVersions } from './modules.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describe('@mezon/cloud - app version comparison', () => {
  it('compares MAJOR.MINOR.PATCH as numbers', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('1.9.0', '1.10.0')).toBe(-1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
    expect(compareVersions('0.0.1', '0.0.0')).toBe(1);
  });
});

class RecordingSender implements LoginCodeSender {
  readonly channel = 'sms' as const;
  readonly sent: LoginCodeMessage[] = [];
  send(message: LoginCodeMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

describePg('@mezon/cloud - module switches, app version check, measurement events', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  let eventStore: CloudEventStore;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  const now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const DAY = 86_400_000n;
  const PROVINCE = '01940000-0000-7000-8000-000000000002';
  const DISTRICT = '01940000-0000-7000-8000-000000000003';
  const ORG = '01940000-0000-7000-8000-00000000aaaa';
  const actor = { id: 'test', name: 'Test' };
  const platform = { kind: 'platform', id: null } as const;

  const get = async (url: string) => {
    const res = await server.inject({ method: 'GET', url });
    return { status: res.statusCode, body: JSON.parse(res.payload) as Record<string, unknown> };
  };
  const post = async (url: string, payload: object) => {
    const res = await server.inject({ method: 'POST', url, payload });
    return { status: res.statusCode, body: JSON.parse(res.payload) as Record<string, unknown> };
  };
  const countOf = (name: string) =>
    eventStore.count({
      name,
      fromMs: unixMsFromBigInt(0n),
      toMs: unixMsFromBigInt(now + 365n * DAY),
    });
  /** Events are written after the response, so a test waits for them. */
  const waitForCount = async (name: string, expected: number) => {
    for (let i = 0; i < 100; i += 1) {
      if ((await countOf(name)) === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await countOf(name), name).toBe(expected);
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-runtime-app-password-123456789';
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
    eventStore = new CloudEventStore(appConn.pool, () => idGen.nextId());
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
      settingsCacheTtlMs: 0,
    });
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('keeps every module off until it is switched on for a region or one shop', async () => {
    const all = await get('/api/v1/platform/modules');
    expect(all.status).toBe(200);
    expect(all.body.modules).toEqual({
      marketplace: false,
      delivery: false,
      pickup: false,
      booking: false,
      driverApp: false,
    });

    await settings.set({
      key: MODULE_SETTINGS.delivery.key,
      scope: { kind: 'region', id: PROVINCE },
      value: true,
      actor,
    });
    await settings.set({
      key: MODULE_SETTINGS.booking.key,
      scope: { kind: 'organization', id: ORG },
      value: true,
      actor,
    });
    // The district inherits from its province; another place stays off.
    const inDistrict = await get(`/api/v1/platform/modules?regionId=${DISTRICT}`);
    expect(inDistrict.body.modules).toMatchObject({ delivery: true, booking: false });
    expect((await get('/api/v1/platform/modules')).body.modules).toMatchObject({ delivery: false });
    const forShop = await get(
      `/api/v1/platform/modules?regionId=${DISTRICT}&organizationId=${ORG}`,
    );
    expect(forShop.body.modules).toMatchObject({ delivery: true, booking: true, pickup: false });
    // One shop may also be switched off inside an open region.
    await settings.set({
      key: MODULE_SETTINGS.delivery.key,
      scope: { kind: 'organization', id: ORG },
      value: false,
      actor,
    });
    expect(
      (await get(`/api/v1/platform/modules?regionId=${DISTRICT}&organizationId=${ORG}`)).body
        .modules,
    ).toMatchObject({ delivery: false });
    expect((await get('/api/v1/platform/modules?regionId=not-a-uuid')).status).toBe(400);
  });

  it('tells an app whether its version is still supported', async () => {
    const check = (platformName: string, version: string) =>
      post('/api/v1/platform/app-version', { platform: platformName, version });
    expect((await check('android', '1.0.0')).body).toMatchObject({
      status: 'ok',
      serverTimeMs: Number(now),
    });

    await settings.set({
      key: APP_VERSION_SETTINGS.android.minSupported.key,
      scope: platform,
      value: '1.2.0',
      actor,
    });
    await settings.set({
      key: APP_VERSION_SETTINGS.android.latest.key,
      scope: platform,
      value: '1.5.0',
      actor,
    });
    expect((await check('android', '1.1.9')).body).toMatchObject({
      status: 'update_required',
      minSupportedVersion: '1.2.0',
      latestVersion: '1.5.0',
    });
    expect((await check('android', '1.3.0')).body.status).toBe('update_recommended');
    expect((await check('android', '1.5.0')).body.status).toBe('ok');
    // Another platform has its own thresholds; the POS is never forced to update.
    expect((await check('ios', '1.0.0')).body.status).toBe('ok');
    expect((await check('pos', '0.0.1')).body.status).toBe('ok');
    expect((await check('android', 'latest')).status).toBe(400);
    expect((await check('symbian', '1.0.0')).status).toBe(400);
  });

  it('records sign-in events without personal data', async () => {
    const asked = await post('/api/v1/account/login/code', {
      phone: '+998901234501',
      deviceId: 'device-runtime-0001',
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const verified = await post('/api/v1/account/login/verify', {
      challengeId: asked.body.challengeId,
      code: sender.sent.at(-1)?.code,
      deviceId: 'device-runtime-0001',
      platform: 'android',
    });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);

    await waitForCount('login_code.requested', 1);
    await waitForCount('account.created', 1);
    await waitForCount('account.signed_in', 1);

    const rows = await adminConn.pool.query<{
      name: string;
      account_id: string | null;
      source: string;
      props_json: string;
    }>('SELECT name, account_id, source, props_json FROM platform_events ORDER BY created_at_ms');
    const created = rows.rows.find((r) => r.name === 'account.created');
    expect(created).toMatchObject({ source: 'android', props_json: '{"platform":"android"}' });
    expect(created?.account_id).toBe((verified.body.account as { id: string }).id);
    expect(JSON.stringify(rows.rows)).not.toContain('998901234501');
  });

  it('never lets measuring break the request, and can be switched off', async () => {
    const errors: string[] = [];
    const recorder = new EventRecorder({
      store: eventStore,
      settings,
      clock,
      onError: (_err, name) => errors.push(name),
    });
    // Props that do not fit the event are refused, quietly.
    await recorder.record(PLATFORM_EVENTS.accountSignedIn, {
      platform: 'fridge',
    } as unknown as { platform: 'android' });
    expect(errors).toEqual(['account.signed_in']);
    expect(await countOf('account.signed_in')).toBe(1);

    await settings.set({ key: EVENT_SETTINGS.enabled.key, scope: platform, value: false, actor });
    await recorder.record(PLATFORM_EVENTS.branchHoursSaved, {}, { organizationId: ORG });
    expect(await countOf('branch.hours_saved')).toBe(0);
    await settings.set({ key: EVENT_SETTINGS.enabled.key, scope: platform, value: null, actor });
    await recorder.record(PLATFORM_EVENTS.branchHoursSaved, {}, { organizationId: ORG });
    expect(await countOf('branch.hours_saved')).toBe(1);
    expect(
      await eventStore.count({
        name: 'branch.hours_saved',
        fromMs: unixMsFromBigInt(0n),
        toMs: unixMsFromBigInt(now + DAY),
        organizationId: '01940000-0000-7000-8000-00000000bbbb',
      }),
    ).toBe(0);
  });

  it('drops events past the retention setting and nothing else', async () => {
    const recorder = new EventRecorder({ store: eventStore, settings, clock });
    await recorder.record(
      PLATFORM_EVENTS.branchProfileSaved,
      {},
      {
        organizationId: ORG,
        occurredAtMs: unixMsFromBigInt(now - 500n * DAY),
      },
    );
    await recorder.record(
      PLATFORM_EVENTS.branchProfileSaved,
      {},
      {
        organizationId: ORG,
        occurredAtMs: unixMsFromBigInt(now - 100n * DAY),
      },
    );
    expect(await recorder.purgeExpired()).toBe(1);
    expect(await countOf('branch.profile_saved')).toBe(1);
    await settings.set({
      key: EVENT_SETTINGS.retentionDays.key,
      scope: platform,
      value: 60,
      actor,
    });
    expect(await recorder.purgeExpired()).toBe(1);
    expect(await countOf('account.created')).toBe(1);

    await expect(appConn.pool.query(`UPDATE platform_events SET name = 'x.y'`)).rejects.toThrow(
      /permission denied/,
    );
  });
});
