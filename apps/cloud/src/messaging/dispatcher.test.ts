import {
  CloudMessageLogStore,
  CloudSettingsStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  type MessageChannelAdapter,
  MessageDispatcher,
  type MessageRecipient,
  type OutboundMessage,
  localMinuteOfDay,
  quietEndsAtMs,
  recipientKeyOf,
} from './dispatcher.js';
import { MESSAGE_TEMPLATES, MESSAGING_SETTINGS } from './templates.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const HOUR = 3_600_000n;
const DAY = 24n * HOUR;
/** 00:00 UTC, which is 05:00 in Tashkent. */
const MIDNIGHT_UTC = 1_795_996_800_000n;
const ms = (value: bigint): UnixMs => unixMsFromBigInt(value);

describe('@mezon/cloud - message quiet hours arithmetic', () => {
  it('turns a moment into the local minute of the day', () => {
    expect(localMinuteOfDay(ms(MIDNIGHT_UTC), 300)).toBe(5 * 60);
    expect(localMinuteOfDay(ms(MIDNIGHT_UTC + 20n * HOUR), 300)).toBe(60);
    expect(localMinuteOfDay(ms(MIDNIGHT_UTC + HOUR), -120)).toBe(23 * 60);
  });

  it('finds the end of the quiet window, across midnight too', () => {
    // 23:30 local: the window ends at 08:00 the next morning, 8.5 hours later.
    const lateEvening = MIDNIGHT_UTC + 18n * HOUR + 30n * 60_000n;
    expect(quietEndsAtMs(ms(lateEvening + 12_345n), 300, '08:00')).toBe(
      ms(lateEvening + 8n * HOUR + 30n * 60_000n),
    );
    // 05:00 local: three hours to go.
    expect(quietEndsAtMs(ms(MIDNIGHT_UTC), 300, '08:00')).toBe(ms(MIDNIGHT_UTC + 3n * HOUR));
  });
});

class RecordingAdapter implements MessageChannelAdapter {
  readonly channel = 'sms' as const;
  readonly sent: OutboundMessage[] = [];
  failNext = false;
  send(message: OutboundMessage) {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('provider said no'));
    }
    this.sent.push(message);
    return Promise.resolve({ providerMessageId: `sms-${this.sent.length}` });
  }
}

describePg('@mezon/cloud - single message sender and send log', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let store: CloudMessageLogStore;
  let dispatcher: MessageDispatcher;
  const adapter = new RecordingAdapter();
  const idGen = new DeterministicUuidV7Generator();
  const actor = { id: 'test', name: 'Test' };
  const platform = { kind: 'platform', id: null } as const;
  /** 12:00 in Tashkent. */
  const NOON = MIDNIGHT_UTC + 7n * HOUR;
  /** 23:30 in Tashkent. */
  const NIGHT = MIDNIGHT_UTC + 18n * HOUR + 30n * 60_000n;
  let now = NOON;
  const clock = { nowMs: (): UnixMs => ms(now) };
  let phoneSeq = 0;

  const person = (extra: Partial<MessageRecipient> = {}): MessageRecipient => {
    phoneSeq += 1;
    return {
      address: `+9989011100${String(phoneSeq).padStart(2, '0')}`,
      locale: 'uz-Latn',
      ...extra,
    };
  };
  const send = (
    category: 'security' | 'transactional' | 'marketing',
    recipient: MessageRecipient,
    idempotencyKey?: string,
  ) =>
    dispatcher.send({
      category,
      channel: 'sms',
      template: MESSAGE_TEMPLATES.loginCode,
      values: { code: '4821', ttl_min: 5 },
      recipient,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  const rowCount = async () =>
    Number(
      (await adminConn.pool.query<{ n: string }>('SELECT count(*) AS n FROM message_log')).rows[0]
        ?.n,
    );
  const setSetting = (key: string, value: unknown) =>
    settings.set({ key, scope: platform, value, actor });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-messaging-app-password-123456789';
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
    store = new CloudMessageLogStore(appConn.pool, () => idGen.nextId());
    dispatcher = new MessageDispatcher({ log: store, settings, clock, adapters: [adapter] });
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  beforeEach(() => {
    now = NOON;
    adapter.sent.length = 0;
    adapter.failNext = false;
  });

  it('is off by default: nothing is sent and nothing is written', async () => {
    const result = await send('transactional', person());
    expect(result).toEqual({ status: 'rejected', reason: 'disabled', logId: null });
    expect(adapter.sent).toHaveLength(0);
    expect(await rowCount()).toBe(0);
    await setSetting(MESSAGING_SETTINGS.dispatchEnabled.key, true);
  });

  it('sends the editable text with the sender name and logs it without the words', async () => {
    await setSetting(MESSAGING_SETTINGS.senderName.key, 'Bozor');
    const recipient = person({ locale: 'ru' });
    const result = await send('transactional', recipient);
    expect(result).toMatchObject({ status: 'sent', providerMessageId: 'sms-1' });
    expect(adapter.sent[0]).toMatchObject({
      address: recipient.address,
      senderName: 'Bozor',
      text: 'Bozor: код входа 4821. Никому не сообщайте код.',
    });

    const rows = await store.listForRecipient(recipientKeyOf('sms', recipient));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: 'transactional',
      channel: 'sms',
      templateKey: 'texts.login_code',
      locale: 'ru',
      status: 'sent',
      providerMessageId: 'sms-1',
      addressHint: recipient.address.slice(-4),
      sentAtMs: NOON,
    });
    const raw = await adminConn.pool.query<{ line: string }>(
      'SELECT message_log::text AS line FROM message_log',
    );
    const stored = raw.rows.map((r) => r.line).join(' ');
    expect(stored).toContain('texts.login_code');
    expect(stored).not.toContain(recipient.address);
    expect(stored).not.toContain('4821');
    await setSetting(MESSAGING_SETTINGS.senderName.key, null);
  });

  it('sends order and security messages at night; marketing waits for the morning', async () => {
    now = NIGHT;
    expect((await send('transactional', person())).status).toBe('sent');
    expect((await send('security', person())).status).toBe('sent');

    const recipient = person({ marketingConsent: true });
    const held = await send('marketing', recipient);
    expect(held).toMatchObject({
      status: 'held',
      reason: 'quiet_hours',
      notBeforeMs: ms(NIGHT + 8n * HOUR + 30n * 60_000n),
    });
    expect(adapter.sent).toHaveLength(2);
    const [row] = await store.listForRecipient(recipientKeyOf('sms', recipient));
    expect(row).toMatchObject({ status: 'held', reason: 'quiet_hours' });
    expect(row?.notBeforeMs).toBe(NIGHT + 8n * HOUR + 30n * 60_000n);

    // The window is a setting: once it is moved, the same moment is no longer quiet.
    await setSetting(MESSAGING_SETTINGS.marketingQuietFrom.key, '00:00');
    await setSetting(MESSAGING_SETTINGS.marketingQuietTo.key, '06:00');
    expect((await send('marketing', recipient)).status).toBe('sent');
    await setSetting(MESSAGING_SETTINGS.marketingQuietFrom.key, null);
    await setSetting(MESSAGING_SETTINGS.marketingQuietTo.key, null);
  });

  it('sends marketing only to people who agreed to it', async () => {
    expect(await send('marketing', person())).toMatchObject({
      status: 'rejected',
      reason: 'no_consent',
    });
    expect(await send('marketing', person({ marketingConsent: false }))).toMatchObject({
      status: 'rejected',
      reason: 'no_consent',
    });
    expect(adapter.sent).toHaveLength(0);
  });

  it('limits marketing per recipient per week and nothing else', async () => {
    const recipient = person({
      accountId: '01940000-0000-7000-8000-00000000c001',
      marketingConsent: true,
    });
    expect((await send('marketing', recipient)).status).toBe('sent');
    // A message the provider refused does not use up the allowance.
    adapter.failNext = true;
    expect(await send('marketing', recipient)).toMatchObject({
      status: 'failed',
      error: 'provider said no',
    });
    expect((await send('marketing', recipient)).status).toBe('sent');
    const refused = await send('marketing', recipient);
    expect(refused).toMatchObject({ status: 'rejected', reason: 'weekly_cap' });
    expect(adapter.sent).toHaveLength(2);

    // Order messages are not counted and not limited; another person has their own allowance.
    expect((await send('transactional', recipient)).status).toBe('sent');
    expect((await send('marketing', person({ marketingConsent: true }))).status).toBe('sent');

    await setSetting(MESSAGING_SETTINGS.marketingMaxPerWeek.key, 3);
    expect((await send('marketing', recipient)).status).toBe('sent');
    expect((await send('marketing', recipient)).status).toBe('rejected');
    await setSetting(MESSAGING_SETTINGS.marketingMaxPerWeek.key, 0);
    expect((await send('marketing', person({ marketingConsent: true }))).status).toBe('rejected');
    await setSetting(MESSAGING_SETTINGS.marketingMaxPerWeek.key, null);

    now = NOON + 7n * DAY + HOUR;
    expect((await send('marketing', recipient)).status).toBe('sent');
  });

  it('holds the weekly limit when several servers send at once', async () => {
    const recipient = person({ marketingConsent: true });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => send('marketing', recipient)),
    );
    expect(results.filter((r) => r.status === 'sent')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(4);
    expect(adapter.sent).toHaveLength(2);
  });

  it('never sends the same idempotency key twice, but lets a failed send be repeated', async () => {
    const recipient = person();
    adapter.failNext = true;
    expect((await send('transactional', recipient, 'order-1:accepted')).status).toBe('failed');
    const first = await send('transactional', recipient, 'order-1:accepted');
    expect(first.status).toBe('sent');
    const again = await send('transactional', recipient, 'order-1:accepted');
    expect(again).toEqual({ status: 'duplicate', logId: (first as { logId: string }).logId });
    expect(adapter.sent).toHaveLength(1);
    expect((await send('transactional', recipient, 'order-1:delivered')).status).toBe('sent');
  });

  it('writes down a channel nobody is connected to', async () => {
    const result = await dispatcher.send({
      category: 'transactional',
      channel: 'push',
      template: MESSAGE_TEMPLATES.loginCode,
      values: { code: '1', ttl_min: 1 },
      recipient: person(),
    });
    expect(result).toMatchObject({ status: 'rejected', reason: 'no_channel' });
    expect(result.status === 'rejected' && result.logId).toBeTruthy();
  });

  it('records what the provider reports about delivery', async () => {
    const reached = person();
    const lost = person();
    const a = await send('transactional', reached);
    const b = await send('transactional', lost);
    if (a.status !== 'sent' || b.status !== 'sent') throw new Error('expected both to be sent');
    now = NOON + 60_000n;
    const report = (providerMessageId: string | null, delivered: boolean) =>
      store.recordDeliveryReport({
        channel: 'sms',
        providerMessageId: providerMessageId ?? '',
        delivered,
        error: delivered ? null : 'absent subscriber',
        nowMs: clock.nowMs(),
      });
    expect(await report(a.providerMessageId, true)).toBe(true);
    expect(await report(b.providerMessageId, false)).toBe(true);
    expect(await report('unknown-id', true)).toBe(false);
    expect(await store.findById(a.logId)).toMatchObject({
      status: 'delivered',
      deliveredAtMs: NOON + 60_000n,
    });
    expect(await store.findById(b.logId)).toMatchObject({
      status: 'failed',
      reason: 'not_delivered',
      error: 'absent subscriber',
    });
  });

  it('drops log rows past the retention setting; the runtime role cannot rewrite the log', async () => {
    const before = await rowCount();
    expect(await dispatcher.purgeExpired()).toBe(0);
    now = NOON + 100n * DAY;
    await send('transactional', person());
    await setSetting(MESSAGING_SETTINGS.logRetentionDays.key, 60);
    expect(await dispatcher.purgeExpired()).toBe(before);
    expect(await rowCount()).toBe(1);

    await expect(
      appConn.pool.query(`UPDATE message_log SET recipient_key = 'account:someone-else'`),
    ).rejects.toThrow(/permission denied/);
  });
});
