import {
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
import { z } from 'zod';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { runSettingsCommand } from '../cli/settings.js';
import { loadCloudConfig } from '../config.js';
import type { LoginCodeMessage, LoginCodeSender } from '../identity/code-sender.js';
import { buildCloudServer } from '../server.js';
import { IDENTITY_SETTINGS, createSettingsRegistry, loadIdentityPolicy } from './definitions.js';
import { SettingsRegistry, defineSetting } from './registry.js';
import { SecretBox } from './secret-box.js';
import { SettingsError, SettingsService } from './settings-service.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;
const KEY = 'a-test-key-for-settings-secrets-0123456789';

describe('@mezon/cloud - settings: secret box and registry', () => {
  it('seals a credential so that only the same key and slot open it', () => {
    const box = new SecretBox(KEY);
    const sealed = box.seal('eskiz-token-123', 'messaging.sms.credentials|platform|');
    expect(sealed).not.toContain('eskiz-token-123');
    expect(box.open(sealed, 'messaging.sms.credentials|platform|')).toBe('eskiz-token-123');
    expect(box.open(sealed, 'messaging.telegram.bot_token|platform|')).toBeNull();
    expect(new SecretBox(`${KEY}x`).open(sealed, 'messaging.sms.credentials|platform|')).toBeNull();
    expect(box.open('garbage', 'x')).toBeNull();
    expect(box.seal('same', 's')).not.toBe(box.seal('same', 's'));
    expect(() => new SecretBox('short')).toThrow();
  });

  it('refuses a duplicate key and a default that fails its own schema', () => {
    const def = defineSetting({
      key: 'test.limit',
      group: 'Test',
      title: 'Test',
      schema: z.number().int().min(1),
      defaultValue: 5,
      scopes: [],
    });
    const registry = new SettingsRegistry().register(def);
    expect(() => registry.register(def)).toThrow(/twice/);
    expect(() => new SettingsRegistry().register({ ...def, defaultValue: 0 })).toThrow(/default/);
    expect(() => new SettingsRegistry().register({ ...def, key: 'NoDots' })).toThrow(/Bad/);
    expect(createSettingsRegistry().listSettings().length).toBeGreaterThan(10);
  });

  it('a merchant setting needs the organization or store scope and is listed for the cabinet', () => {
    const def = defineSetting({
      key: 'test.merchant',
      group: 'Test',
      title: 'Test',
      schema: z.boolean(),
      defaultValue: true,
      scopes: ['region'],
      merchantEditable: true,
    });
    expect(() => new SettingsRegistry().register(def)).toThrow(/merchant/);
    const ok = new SettingsRegistry().register({ ...def, scopes: ['store'] });
    expect(ok.listMerchantSettings().map((d) => d.key)).toEqual(['test.merchant']);
    const keys = createSettingsRegistry()
      .listMerchantSettings()
      .map((d) => d.key);
    expect(keys).toEqual(
      expect.arrayContaining(['shop.fulfilment.modes', 'shop.orders.min_total_tiyin']),
    );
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

describePg('@mezon/cloud - settings mechanism (phase 0)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let service: SettingsService;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const DAY = 86_400_000n;
  const at = (offset: bigint): UnixMs => unixMsFromBigInt(now + offset);

  const COUNTRY = '01940000-0000-7000-8000-000000000001';
  const PROVINCE = '01940000-0000-7000-8000-000000000002';
  const DISTRICT = '01940000-0000-7000-8000-000000000003';
  const ORG = '01940000-0000-7000-8000-00000000aaaa';
  const platform = { kind: 'platform', id: null } as const;
  const actor = { id: 'platform_admin:1', name: 'Suxrob' };

  const fee = defineSetting({
    key: 'test.delivery.base_fee_tiyin',
    group: 'Test',
    title: 'Yetkazish bazaviy narxi',
    schema: z.number().int().min(0).max(100_000_000),
    defaultValue: 500_000,
    scopes: ['region', 'organization'],
    minNoticeDays: 7,
  });
  const greeting = defineSetting({
    key: 'test.greeting',
    group: 'Test',
    title: 'Salomlashuv matni',
    schema: z.string().min(1).max(50),
    defaultValue: 'Assalomu alaykum',
    scopes: ['region'],
  });
  const platformOnly = defineSetting({
    key: 'test.platform_only',
    group: 'Test',
    title: 'Faqat platforma',
    schema: z.boolean(),
    defaultValue: false,
    scopes: [],
  });

  const code = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof SettingsError) return err.code;
      throw err;
    }
    return 'no error';
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-settings-app-password-12345678';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    // The service runs as the runtime role: its grants are part of what is tested.
    service = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
      registry: createSettingsRegistry().register(fee, greeting, platformOnly),
      clock,
      secretBox: new SecretBox(KEY),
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

  it('returns the default until something overrides it', async () => {
    expect(await service.get(greeting)).toBe('Assalomu alaykum');
    const view = (await service.describe()).find((v) => v.key === greeting.key);
    expect(view).toMatchObject({ value: 'Assalomu alaykum', source: 'default', pending: [] });
  });

  it('resolves organization, then region and its parents, then platform', async () => {
    await service.set({ key: greeting.key, scope: platform, value: 'Salom', actor });
    await service.set({
      key: greeting.key,
      scope: { kind: 'region', id: PROVINCE },
      value: 'Samarqandga xush kelibsiz',
      actor,
    });
    expect(await service.get(greeting)).toBe('Salom');
    expect(await service.get(greeting, { regionId: COUNTRY })).toBe('Salom');
    // The district has no value of its own: it inherits from the province above it.
    expect(await service.get(greeting, { regionId: DISTRICT })).toBe('Samarqandga xush kelibsiz');
    await service.set({
      key: greeting.key,
      scope: { kind: 'region', id: DISTRICT },
      value: "Kattaqo'rg'on",
      actor,
    });
    expect(await service.get(greeting, { regionId: DISTRICT })).toBe("Kattaqo'rg'on");
    // Removing the district override falls back to the province again.
    await service.set({
      key: greeting.key,
      scope: { kind: 'region', id: DISTRICT },
      value: null,
      actor,
    });
    expect(await service.get(greeting, { regionId: DISTRICT })).toBe('Samarqandga xush kelibsiz');

    await service.set({
      key: fee.key,
      scope: { kind: 'organization', id: ORG },
      value: 0,
      actor,
      urgent: true,
      note: 'Pilot uchun bepul',
    });
    expect(await service.get(fee, { organizationId: ORG, regionId: DISTRICT })).toBe(0);
    expect(await service.get(fee, { regionId: DISTRICT })).toBe(500_000);
    const view = (await service.describe({ organizationId: ORG })).find((v) => v.key === fee.key);
    expect(view?.source).toBe('organization');
  });

  it('keeps a future change out of force until its time, and lets it be cancelled', async () => {
    const saved = await service.set({
      key: greeting.key,
      scope: platform,
      value: 'Yangi yil bilan',
      effectiveFromMs: at(3n * DAY),
      actor,
    });
    expect(await service.get(greeting)).toBe('Salom');
    expect(await service.get(greeting, { atMs: at(4n * DAY) })).toBe('Yangi yil bilan');
    const pending = (await service.describe()).find((v) => v.key === greeting.key)?.pending;
    expect(pending).toEqual([
      expect.objectContaining({ id: saved.id, value: 'Yangi yil bilan', changedByName: 'Suxrob' }),
    ]);

    await service.cancelPending(saved.id, actor);
    expect(await service.get(greeting, { atMs: at(4n * DAY) })).toBe('Salom');
    expect(await code(() => service.cancelPending(saved.id, actor))).toBe('NOTHING_TO_CANCEL');

    const later = await service.set({
      key: greeting.key,
      scope: platform,
      value: 'Bahor',
      effectiveFromMs: at(DAY),
      actor,
    });
    now += 2n * DAY;
    expect(await service.get(greeting)).toBe('Bahor');
    // What is already in force cannot be cancelled, only changed by a new row.
    expect(await code(() => service.cancelPending(later.id, actor))).toBe('NOTHING_TO_CANCEL');
    // The value an old order was made under can still be asked for.
    expect(await service.get(greeting, { atMs: at(-2n * DAY) })).toBe('Salom');
  });

  it('demands notice for keys that affect merchants and drivers', async () => {
    const soon = { key: fee.key, scope: platform, value: 600_000, actor } as const;
    expect(await code(() => service.set(soon))).toBe('NOTICE_TOO_SHORT');
    expect(await code(() => service.set({ ...soon, urgent: true }))).toBe('NOTICE_TOO_SHORT');
    await service.set({ ...soon, effectiveFromMs: at(7n * DAY) });
    expect(await service.get(fee)).toBe(500_000);
    expect(await service.get(fee, { atMs: at(8n * DAY) })).toBe(600_000);
    await service.set({ ...soon, value: 550_000, urgent: true, note: 'Xato tuzatildi' });
    expect(await service.get(fee)).toBe(550_000);
  });

  it('rejects what does not fit', async () => {
    const base = { scope: platform, actor } as const;
    expect(await code(() => service.set({ ...base, key: 'no.such.key', value: 1 }))).toBe(
      'UNKNOWN_KEY',
    );
    expect(await code(() => service.set({ ...base, key: greeting.key, value: 42 }))).toBe(
      'INVALID_VALUE',
    );
    expect(await code(() => service.set({ ...base, key: greeting.key, value: '' }))).toBe(
      'INVALID_VALUE',
    );
    expect(
      await code(() =>
        service.set({
          key: platformOnly.key,
          scope: { kind: 'region', id: DISTRICT },
          value: true,
          actor,
        }),
      ),
    ).toBe('SCOPE_NOT_ALLOWED');
    expect(
      await code(() =>
        service.set({
          key: greeting.key,
          scope: { kind: 'organization', id: ORG },
          value: 'x',
          actor,
        }),
      ),
    ).toBe('SCOPE_NOT_ALLOWED');
    expect(
      await code(() =>
        service.set({ ...base, key: greeting.key, value: 'x', effectiveFromMs: at(-DAY) }),
      ),
    ).toBe('EFFECTIVE_IN_PAST');
  });

  it('keeps the whole history and lets nobody rewrite it', async () => {
    const history = await service.history(greeting.key, platform);
    expect(history.map((r) => r.valueJson)).toEqual(['"Bahor"', '"Yangi yil bilan"', '"Salom"']);
    expect(history[1]?.cancelledAtMs).not.toBeNull();
    expect(history.every((r) => r.changedBy === 'platform_admin:1')).toBe(true);

    await expect(
      appConn.pool.query(`UPDATE platform_settings SET value_json = '"hack"'`),
    ).rejects.toThrow(/permission denied/);
    await expect(appConn.pool.query('DELETE FROM platform_settings')).rejects.toThrow(
      /permission denied/,
    );
  });

  it('ignores a stored value that no longer fits the schema', async () => {
    await adminConn.pool.query(
      `INSERT INTO platform_settings (id, created_at_ms, updated_at_ms, key, scope_kind, value_json,
              effective_from_ms, changed_by, changed_by_name)
       VALUES ($1, $2, $2, 'test.platform_only', 'platform', '"not a boolean"', $2, 'old', 'old')`,
      [idGen.nextId(), now],
    );
    expect(await service.get(platformOnly)).toBe(false);
  });

  it('stores credentials encrypted and never shows them', async () => {
    const key = 'messaging.sms.credentials';
    expect(await service.getSecret(key)).toBeNull();
    const first = await service.setSecret({ key, scope: platform, value: 'eskiz:PAROL-1', actor });
    expect(first.version).toBe(1);
    expect(await service.getSecret(key)).toBe('eskiz:PAROL-1');

    const stored = await adminConn.pool.query<{ ciphertext: string }>(
      'SELECT ciphertext FROM platform_secrets WHERE key = $1',
      [key],
    );
    expect(stored.rows[0]?.ciphertext.startsWith('v1.')).toBe(true);
    expect(stored.rows[0]?.ciphertext).not.toContain('PAROL');

    const views = await service.describeSecrets();
    expect(views.find((v) => v.key === key)).toMatchObject({
      isSet: true,
      version: 1,
      changedByName: 'Suxrob',
    });
    expect(JSON.stringify(views)).not.toContain('PAROL');

    expect(
      (await service.setSecret({ key, scope: platform, value: 'eskiz:PAROL-2', actor })).version,
    ).toBe(2);
    expect(await service.getSecret(key)).toBe('eskiz:PAROL-2');
    await service.setSecret({ key, scope: platform, value: null, actor });
    expect(await service.getSecret(key)).toBeNull();
    expect((await service.describeSecrets()).find((v) => v.key === key)?.isSet).toBe(false);

    expect(
      await code(() =>
        service.setSecret({ key: 'no.such.secret', scope: platform, value: 'x', actor }),
      ),
    ).toBe('UNKNOWN_KEY');

    // A server without the key cannot store or read credentials, and says so.
    const keyless = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock,
      secretBox: null,
      cacheTtlMs: 0,
    });
    expect(await code(() => keyless.setSecret({ key, scope: platform, value: 'x', actor }))).toBe(
      'SECRETS_UNAVAILABLE',
    );
    expect(await keyless.getSecret(key)).toBeNull();
  });

  it('drives the sign-in rules: a change from the command line reaches the running server', async () => {
    const ask = async (phone: string, deviceId: string) => {
      const res = await server.inject({
        method: 'POST',
        url: '/api/v1/account/login/code',
        payload: { phone, deviceId },
      });
      return { status: res.statusCode, body: JSON.parse(res.payload) as { codeLength?: number } };
    };
    const first = await ask('+998901110001', 'device-settings-0001');
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.codeLength).toBe(6);
    expect(sender.sent.at(-1)?.code).toHaveLength(6);

    const lines: string[] = [];
    const cli = (command: string, args: Record<string, string>, env: NodeJS.ProcessEnv = {}) =>
      runSettingsCommand(command, args, {
        pool: appConn.pool,
        secretKey: KEY,
        env,
        nowMs: clock.nowMs,
        log: (line) => lines.push(line),
      });
    await cli('set', { key: 'identity.code.length', value: '4', by: 'Suxrob', note: 'sinov' });
    await cli('set', { key: 'identity.phone.allowed_prefixes', value: '["+99890"]' });

    const second = await ask('+998901110002', 'device-settings-0002');
    expect(second.body.codeLength).toBe(4);
    expect(sender.sent.at(-1)?.code).toHaveLength(4);
    expect((await ask('+998931110003', 'device-settings-0003')).status).not.toBe(200);

    const policy = await loadIdentityPolicy(service, { sessionTtlSec: 60 });
    expect(policy).toMatchObject({
      codeLength: 4,
      allowedPhonePrefixes: ['+99890'],
      sessionTtlSec: 60,
    });
    expect(await service.get(IDENTITY_SETTINGS.codeTtlSec)).toBe(300);

    await cli('list', {});
    expect(lines.some((l) => l.startsWith('identity.code.length = 4  [platform]'))).toBe(true);
    await cli('history', { key: 'identity.code.length' });
    expect(lines.at(-1)).toContain('by Suxrob');
    expect(lines.at(-1)).toContain('"sinov"');

    await cli(
      'secret-set',
      { key: 'messaging.telegram.bot_token', 'value-env': 'BOT' },
      { BOT: '123:ABC' },
    );
    await cli('secrets', {});
    expect(lines.join('\n')).not.toContain('123:ABC');
    expect(lines.some((l) => l.includes('messaging.telegram.bot_token [platform]: set'))).toBe(
      true,
    );
    await expect(cli('set', { key: 'identity.code.length', value: '99' })).rejects.toThrow();
    await expect(cli('set', { key: 'identity.code.length', value: 'six' })).rejects.toThrow(/JSON/);

    await cli('reset', { key: 'identity.code.length' });
    await cli('reset', { key: 'identity.phone.allowed_prefixes' });
    expect((await ask('+998931110004', 'device-settings-0004')).body.codeLength).toBe(6);
  });
});
