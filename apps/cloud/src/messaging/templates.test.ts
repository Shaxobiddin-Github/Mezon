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
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from '../config.js';
import type { LoginCodeMessage, LoginCodeSender } from '../identity/code-sender.js';
import { buildCloudServer } from '../server.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsError, SettingsService } from '../settings/settings-service.js';
import {
  MESSAGE_TEMPLATES,
  MESSAGING_SETTINGS,
  defineTemplate,
  fillTemplate,
  isQuietTime,
} from './templates.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describe('@mezon/cloud - message templates', () => {
  const template = defineTemplate({
    key: 'texts.sample',
    title: 'Sample',
    placeholders: ['code', 'name'],
    required: ['code'],
    maxLength: 40,
    defaults: { 'uz-Latn': 'Kod {code}', 'uz-Cyrl': 'Код {code}', ru: 'Код {code}' },
  });
  const all = (text: string) => ({ 'uz-Latn': text, 'uz-Cyrl': text, ru: text });

  it('fills placeholders in one pass and leaves unknown ones alone', () => {
    expect(fillTemplate('{name}: {code} {code}', { name: 'A', code: 12 })).toBe('A: 12 12');
    // A value that looks like a placeholder is not expanded again.
    expect(fillTemplate('{name} {code}', { name: '{code}', code: '7' })).toBe('{code} 7');
    expect(fillTemplate('{other}', {})).toBe('{other}');
  });

  it('refuses a text without its required value, with an unknown one, or too long', () => {
    const { schema } = template.setting;
    expect(schema.safeParse(all('Salom {name}, kod {code}')).success).toBe(true);
    expect(schema.safeParse(all('Salom {name}')).success).toBe(false);
    expect(schema.safeParse(all('{code} {phone}')).success).toBe(false);
    expect(schema.safeParse(all(`{code} ${'x'.repeat(40)}`)).success).toBe(false);
    expect(schema.safeParse({ 'uz-Latn': '{code}', ru: '{code}' }).success).toBe(false);
  });

  it('keeps every shipped default valid and inside one SMS', () => {
    for (const t of Object.values(MESSAGE_TEMPLATES)) {
      expect(t.setting.schema.safeParse(t.setting.defaultValue).success, t.setting.key).toBe(true);
      const filled = fillTemplate(t.setting.defaultValue['uz-Cyrl'], {
        code: '123456',
        ttl_min: 5,
        sender: 'Guzar',
      });
      expect(filled.length, t.setting.key).toBeLessThanOrEqual(70);
    }
  });

  it('knows the quiet hours, across midnight too', () => {
    expect(isQuietTime(23 * 60, '22:00', '08:00')).toBe(true);
    expect(isQuietTime(7 * 60 + 59, '22:00', '08:00')).toBe(true);
    expect(isQuietTime(8 * 60, '22:00', '08:00')).toBe(false);
    expect(isQuietTime(12 * 60, '22:00', '08:00')).toBe(false);
    expect(isQuietTime(13 * 60, '12:00', '14:00')).toBe(true);
    expect(isQuietTime(14 * 60, '12:00', '14:00')).toBe(false);
    expect(isQuietTime(3 * 60, '00:00', '00:00')).toBe(false);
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

describePg('@mezon/cloud - the login message uses the editable text', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(1_796_000_000_000n) };
  const actor = { id: 'test', name: 'Test' };
  const platform = { kind: 'platform', id: null } as const;
  let device = 0;

  const askCode = async (phone: string, locale?: string) => {
    device += 1;
    const res = await server.inject({
      method: 'POST',
      url: '/api/v1/account/login/code',
      payload: { phone, deviceId: `device-texts-${String(device).padStart(4, '0')}`, locale },
    });
    expect(res.statusCode, res.payload).toBe(200);
    const last = sender.sent.at(-1);
    if (!last) throw new Error('nothing was sent');
    return last;
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-texts-app-password-1234567890';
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

  it('sends the default wording in the language that was asked for', async () => {
    const uz = await askCode('+998901234601');
    expect(uz.text).toBe(
      `Guzar: kirish kodi ${uz.code}. Kodni hech kimga bermang. 5 daqiqa amal qiladi.`,
    );
    const ru = await askCode('+998901234602', 'ru');
    expect(ru.text).toBe(`Guzar: код входа ${ru.code}. Никому не сообщайте код.`);
  });

  it('picks up a changed text and sender name without a restart', async () => {
    await settings.set({
      key: MESSAGE_TEMPLATES.loginCode.setting.key,
      scope: platform,
      value: {
        'uz-Latn': '{sender} kodi: {code}',
        'uz-Cyrl': '{sender} коди: {code}',
        ru: 'Код {sender}: {code}',
      },
      actor,
    });
    await settings.set({
      key: MESSAGING_SETTINGS.senderName.key,
      scope: platform,
      value: 'Bozor',
      actor,
    });
    const sent = await askCode('+998901234603');
    expect(sent.text).toBe(`Bozor kodi: ${sent.code}`);
  });

  it('refuses a login text that lost its code', async () => {
    await expect(
      settings.set({
        key: MESSAGE_TEMPLATES.loginCode.setting.key,
        scope: platform,
        value: { 'uz-Latn': 'Salom', 'uz-Cyrl': 'Салом', ru: 'Привет' },
        actor,
      }),
    ).rejects.toBeInstanceOf(SettingsError);
  });
});
