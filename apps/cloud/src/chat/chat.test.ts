import {
  type ChatOrderRow,
  CloudChatStore,
  CloudDeliveryStore,
  CloudSettingsStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { DeliveryOrderService } from '../delivery/order-service.js';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { ChatError, ChatService, chatClosesAt, isChatOpen, isParticipant } from './chat-service.js';
import { CHAT_SETTINGS } from './chat-settings.js';
import type { MaskedCallProvider, MaskedCallRequest } from './masked-call.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const chatOrder = (over: Partial<ChatOrderRow> = {}): ChatOrderRow => ({
  id: 'o1',
  regionId: null,
  status: 'preparing',
  statusChangedAtMs: 1_000_000n,
  customerAccountId: 'u1',
  customerPhone: '+998901234567',
  courierAccountId: 'c1',
  ...over,
});

describe('@mezon/cloud - order chat rules', () => {
  it('lets in only the customer and the courier written on the order', () => {
    const order = chatOrder();
    expect(isParticipant({ kind: 'customer', id: 'u1' }, order)).toBe(true);
    expect(isParticipant({ kind: 'customer', id: 'u2' }, order)).toBe(false);
    expect(isParticipant({ kind: 'customer', id: null }, order)).toBe(false);
    expect(isParticipant({ kind: 'courier', id: 'c1' }, order)).toBe(true);
    expect(isParticipant({ kind: 'courier', id: 'c2' }, order)).toBe(false);
    // An order nobody carries yet has no courier in its conversation.
    expect(
      isParticipant({ kind: 'courier', id: 'c1' }, chatOrder({ courierAccountId: null })),
    ).toBe(false);
    expect(isParticipant({ kind: 'merchant', id: 'm1' }, order)).toBe(true);
    expect(isParticipant({ kind: 'operator', id: 'op' }, order)).toBe(true);
  });

  it('closes with the order, after the grace time', () => {
    const rules = { closedStatuses: ['closed', 'cancelled'], closeGraceMin: 0 };
    const at = (ms: bigint) => unixMsFromBigInt(ms);
    expect(chatClosesAt(chatOrder(), rules)).toBeNull();
    expect(isChatOpen(chatOrder({ status: 'delivered' }), rules, at(9_000_000n))).toBe(true);
    expect(isChatOpen(chatOrder({ status: 'closed' }), rules, at(1_000_000n))).toBe(false);
    expect(isChatOpen(chatOrder({ status: 'cancelled' }), rules, at(1_000_001n))).toBe(false);
    const grace = { ...rules, closeGraceMin: 10 };
    const closed = chatOrder({ status: 'closed' });
    expect(chatClosesAt(closed, grace)).toBe(at(1_600_000n));
    expect(isChatOpen(closed, grace, at(1_599_999n))).toBe(true);
    expect(isChatOpen(closed, grace, at(1_600_000n))).toBe(false);
    // Which statuses close the conversation is a setting.
    const early = { closedStatuses: ['delivered', 'closed', 'cancelled'], closeGraceMin: 0 };
    expect(isChatOpen(chatOrder({ status: 'delivered' }), early, at(1_000_000n))).toBe(false);
  });
});

// Each step is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg('@mezon/cloud - order chat in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  let chat: ChatService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
  const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const CUSTOMER = '01940000-0000-7000-8000-00000000eeee';
  const COURIER = '01940000-0000-7000-8000-00000000dddd';
  const staff = { id: 'test', name: 'Test' };
  const merchant = { kind: 'merchant', id: 'm1' } as const;
  const customer = { kind: 'customer', id: CUSTOMER } as const;
  const courier = { kind: 'courier', id: COURIER } as const;
  const calls: MaskedCallRequest[] = [];
  const provider: MaskedCallProvider = {
    key: 'test_pbx',
    connect: (request) => {
      calls.push(request);
      return Promise.resolve({
        maskedNumber: '+998712000000',
        expiresAtMs: unixMsFromBigInt(now + 600_000n),
      });
    },
  };

  const refusal = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
    } catch (err) {
      if (err instanceof ChatError) return err.code;
      throw err;
    }
    return 'NOT_REFUSED';
  };
  const set = (key: string, value: unknown, org: UuidV7 = ORG) =>
    settings.set({ key, scope: { kind: 'organization', id: org }, value, actor: staff });
  const place = (organizationId: UuidV7 = ORG) =>
    orders.place({
      organizationId,
      storeId: STORE,
      source: 'customer',
      actor: customer,
      customerAccountId: CUSTOMER,
      customerPhone: '+998901234567',
      pickup: { lat: 40.1, lon: 67.84 },
      drop: { lat: 40.11, lon: 67.84 },
      goodsTotalTiyin: 8_500_000n,
    });
  const move = (
    orderId: string,
    to: Parameters<DeliveryOrderService['move']>[0]['to'],
    extra: Partial<Parameters<DeliveryOrderService['move']>[0]> = {},
  ) => orders.move({ organizationId: ORG, orderId, to, actor: merchant, ...extra });
  const say = (orderId: string, actor: Parameters<ChatService['send']>[0]['actor'], body: string) =>
    chat.send({ organizationId: ORG, orderId, actor, body });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-chat-app-password-12345678';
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
    orders = new DeliveryOrderService({
      store: new CloudDeliveryStore(appConn.pool, () => idGen.nextId()),
      settings,
      clock,
    });
    chat = new ChatService({
      store: new CloudChatStore(appConn.pool, () => idGen.nextId()),
      settings,
      clock,
      callProviders: [provider],
      phoneOf: (_org, party) => Promise.resolve(party.kind === 'courier' ? '+998935550000' : null),
    });
    for (const id of [ORG, OTHER]) await set(MODULE_SETTINGS.delivery.key, true, id);
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('is switched off until the setting turns it on', async () => {
    const order = await place();
    expect(await refusal(say(order.id, customer, 'Salom'))).toBe('CHAT_NOT_AVAILABLE');
    expect(
      await refusal(chat.list({ organizationId: ORG, orderId: order.id, actor: customer })),
    ).toBe('CHAT_NOT_AVAILABLE');
    await set(CHAT_SETTINGS.enabled.key, true);
    // The other organization has not switched it on.
    const foreign = await place(OTHER);
    expect(
      await refusal(
        chat.send({ organizationId: OTHER, orderId: foreign.id, actor: customer, body: 'x' }),
      ),
    ).toBe('CHAT_NOT_AVAILABLE');
  });

  it('carries messages between the sides of one order, in order', async () => {
    const order = await place();
    const first = await say(order.id, customer, '  Eshik oldida kutaman  ');
    expect(first).toMatchObject({
      senderKind: 'customer',
      senderId: CUSTOMER,
      body: 'Eshik oldida kutaman',
    });
    now += 1_000n;
    await say(order.id, merchant, '10 daqiqada tayyor');
    await say(order.id, { kind: 'operator', id: 'op1' }, 'Operator: yordam kerakmi?');

    const all = await chat.list({ organizationId: ORG, orderId: order.id, actor: merchant });
    expect(all.map((m) => m.senderKind)).toEqual(['customer', 'merchant', 'operator']);
    const rest = await chat.list({
      organizationId: ORG,
      orderId: order.id,
      actor: customer,
      afterId: first.id,
    });
    expect(rest.map((m) => m.body)).toEqual(['10 daqiqada tayyor', 'Operator: yordam kerakmi?']);
    const page = await chat.list({
      organizationId: ORG,
      orderId: order.id,
      actor: customer,
      limit: 1,
    });
    expect(page).toHaveLength(1);
  });

  it('refuses a stranger, an empty or too long message, and another organization', async () => {
    const order = await place();
    const stranger = { kind: 'customer', id: '01940000-0000-7000-8000-00000000ffff' } as const;
    expect(await refusal(say(order.id, stranger, 'Salom'))).toBe('CHAT_NOT_PARTICIPANT');
    expect(
      await refusal(chat.list({ organizationId: ORG, orderId: order.id, actor: stranger })),
    ).toBe('CHAT_NOT_PARTICIPANT');
    // No courier carries the order yet.
    expect(await refusal(say(order.id, courier, 'Salom'))).toBe('CHAT_NOT_PARTICIPANT');
    expect(await refusal(say(order.id, customer, '   '))).toBe('CHAT_MESSAGE_EMPTY');
    expect(await refusal(say(order.id, customer, 'x'.repeat(1001)))).toBe('CHAT_MESSAGE_TOO_LONG');
    expect(await refusal(say('01940000-0000-7000-8000-000000000404', merchant, 'x'))).toBe(
      'ORDER_NOT_FOUND',
    );
    // RLS: the same order asked through another organization does not exist.
    await set(CHAT_SETTINGS.enabled.key, true, OTHER);
    expect(
      await refusal(
        chat.send({ organizationId: OTHER, orderId: order.id, actor: merchant, body: 'x' }),
      ),
    ).toBe('ORDER_NOT_FOUND');
    await set(CHAT_SETTINGS.enabled.key, false, OTHER);
  });

  it('follows the settings: who may write and how often', async () => {
    const order = await place();
    await set(CHAT_SETTINGS.writers.key, ['merchant', 'operator']);
    expect(await refusal(say(order.id, customer, 'Salom'))).toBe('CHAT_WRITER_NOT_ALLOWED');
    // A side that may not write still reads.
    await say(order.id, merchant, 'Buyurtmangiz qabul qilindi');
    expect(
      await chat.list({ organizationId: ORG, orderId: order.id, actor: customer }),
    ).toHaveLength(1);
    await set(CHAT_SETTINGS.writers.key, CHAT_SETTINGS.writers.defaultValue);

    await set(CHAT_SETTINGS.maxMessagesPerMinute.key, 2);
    await say(order.id, customer, '1');
    await say(order.id, customer, '2');
    expect(await refusal(say(order.id, customer, '3'))).toBe('CHAT_RATE_LIMITED');
    // The limit is per participant, and a minute later it is free again.
    await say(order.id, merchant, 'javob');
    now += 61_000n;
    await say(order.id, customer, '3');
    await set(CHAT_SETTINGS.maxMessagesPerMinute.key, 20);
  });

  it('counts unread messages per participant', async () => {
    const order = await place();
    const state = (actor: typeof customer | typeof merchant) =>
      chat.state({ organizationId: ORG, orderId: order.id, actor });
    await say(order.id, customer, 'Salom');
    const second = await say(order.id, customer, 'Qachon keladi?');
    expect(await state(merchant)).toMatchObject({ open: true, closesAtMs: null, unread: 2 });
    // Own messages are never unread.
    expect((await state(customer)).unread).toBe(0);
    await chat.markRead({
      organizationId: ORG,
      orderId: order.id,
      actor: merchant,
      lastReadMessageId: second.id,
    });
    expect((await state(merchant)).unread).toBe(0);
    const reply = await say(order.id, merchant, '15 daqiqada');
    expect((await state(customer)).unread).toBe(1);
    // The mark only moves forward, and must name a message of this conversation.
    await chat.markRead({
      organizationId: ORG,
      orderId: order.id,
      actor: customer,
      lastReadMessageId: reply.id,
    });
    await chat.markRead({
      organizationId: ORG,
      orderId: order.id,
      actor: customer,
      lastReadMessageId: second.id,
    });
    expect((await state(customer)).unread).toBe(0);
    expect(
      await refusal(
        chat.markRead({
          organizationId: ORG,
          orderId: order.id,
          actor: customer,
          lastReadMessageId: '01940000-0000-7000-8000-000000000404',
        }),
      ),
    ).toBe('CHAT_MESSAGE_NOT_FOUND');
  });

  it('lets the courier in once it carries the order, and closes with the order', async () => {
    const order = await place();
    await move(order.id, 'accepted');
    await move(order.id, 'preparing', { prepMinutes: 20 });
    await move(order.id, 'ready');
    await move(order.id, 'on_the_way', { ownCourierAccountId: COURIER });
    await say(order.id, courier, "Yo'ldaman");
    await move(order.id, 'delivered', { actor: courier });
    // Delivered is not closed yet: the sides may still settle a question.
    await say(order.id, customer, 'Rahmat, oldim');
    now += 60_000n;
    await move(order.id, 'closed');
    expect(await refusal(say(order.id, customer, 'Yana bir savol'))).toBe('CHAT_CLOSED');
    expect(await refusal(say(order.id, merchant, 'x'))).toBe('CHAT_CLOSED');
    const state = await chat.state({ organizationId: ORG, orderId: order.id, actor: customer });
    expect(state).toMatchObject({ open: false, closesAtMs: now });
    // The history stays readable.
    expect(
      await chat.list({ organizationId: ORG, orderId: order.id, actor: customer }),
    ).toHaveLength(2);

    // With a grace time the conversation outlives the order by that long.
    await set(CHAT_SETTINGS.closeGraceMin.key, 10);
    await say(order.id, customer, 'Chek kerak edi');
    now += 10n * 60_000n;
    expect(await refusal(say(order.id, customer, 'x'))).toBe('CHAT_CLOSED');
    await set(CHAT_SETTINGS.closeGraceMin.key, 0);

    const cancelled = await place();
    await move(cancelled.id, 'cancelled', { cancelReason: 'out_of_stock' });
    expect(await refusal(say(cancelled.id, customer, 'Nega?'))).toBe('CHAT_CLOSED');
  });

  it('never changes or removes a message (the runtime role cannot)', async () => {
    const order = await place();
    const message = await say(order.id, customer, 'Salom');
    const client = await appConn.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organization_id', $1, true)", [ORG]);
      await expect(
        client.query('UPDATE order_chat_messages SET body = $1 WHERE id = $2', ['x', message.id]),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    const again = await appConn.pool.connect();
    try {
      await again.query('BEGIN');
      await again.query("SELECT set_config('app.organization_id', $1, true)", [ORG]);
      await expect(
        again.query('DELETE FROM order_chat_messages WHERE id = $1', [message.id]),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await again.query('ROLLBACK');
      again.release();
    }
  });

  it('keeps masked calling shut until it is switched on and a provider is connected', async () => {
    const order = await place();
    await move(order.id, 'accepted');
    await move(order.id, 'preparing', { prepMinutes: 20 });
    await move(order.id, 'ready');
    await move(order.id, 'on_the_way', { ownCourierAccountId: COURIER });
    const call = (
      actor: Parameters<ChatService['requestCall']>[0]['actor'],
      callee: 'customer' | 'courier' | 'merchant',
    ) => chat.requestCall({ organizationId: ORG, orderId: order.id, actor, callee });

    expect(await refusal(call(courier, 'customer'))).toBe('CALL_NOT_AVAILABLE');
    await set(CHAT_SETTINGS.callsEnabled.key, true);
    // Switched on, but the provider setting still says `none`.
    expect(await refusal(call(courier, 'customer'))).toBe('CALL_NOT_AVAILABLE');
    await settings.set({
      key: CHAT_SETTINGS.callProvider.key,
      scope: { kind: 'platform', id: null },
      value: 'test_pbx',
      actor: staff,
    });

    const session = await call(courier, 'customer');
    expect(session.maskedNumber).toBe('+998712000000');
    expect(calls.at(-1)).toMatchObject({
      orderId: order.id,
      callerPhone: '+998935550000',
      calleePhone: '+998901234567',
      ttlSec: 600,
    });
    await call(customer, 'courier');
    expect(calls.at(-1)).toMatchObject({
      callerPhone: '+998901234567',
      calleePhone: '+998935550000',
    });
    // No number is known for the merchant, and a stranger cannot call at all.
    expect(await refusal(call(customer, 'merchant'))).toBe('CALL_TARGET_UNKNOWN');
    expect(await refusal(call(customer, 'customer'))).toBe('CALL_TARGET_UNKNOWN');
    expect(await refusal(call({ kind: 'courier', id: 'someone-else' }, 'customer'))).toBe(
      'CHAT_NOT_PARTICIPANT',
    );
    await set(CHAT_SETTINGS.callers.key, ['courier']);
    expect(await refusal(call(customer, 'courier'))).toBe('CALL_CALLER_NOT_ALLOWED');
    await set(CHAT_SETTINGS.callers.key, CHAT_SETTINGS.callers.defaultValue);

    await move(order.id, 'delivered', { actor: courier });
    await move(order.id, 'closed');
    const before = calls.length;
    expect(await refusal(call(courier, 'customer'))).toBe('CHAT_CLOSED');
    expect(calls).toHaveLength(before);
  });
});
