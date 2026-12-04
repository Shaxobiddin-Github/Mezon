import {
  CloudDeliveryStore,
  CloudPaymentStore,
  CloudSettingsStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { DeliveryOrderService } from '../delivery/order-service.js';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SecretBox } from '../settings/secret-box.js';
import { SettingsService } from '../settings/settings-service.js';
import { PAYMENT_SETTINGS, paymentSecretKey } from './payment-settings.js';
import {
  PAYME_SETTINGS,
  PaymeMerchantApi,
  parsePaymeCredentials,
  paymeCheckoutUrl,
} from './payme-merchant.js';
import { registerPaymeRoutes } from './payme-routes.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describe('@mezon/cloud - Payme checkout address and credentials', () => {
  it('builds the address exactly as the documentation example does', () => {
    // The example of developer.help.paycom.uz: m, ac.order_id and a, joined by ";" and base64.
    expect(
      paymeCheckoutUrl({
        environment: 'live',
        merchantId: '587f72c72cac0d162c722ae2',
        orderId: '197',
        amountTiyin: 500n,
      }),
    ).toBe(
      'https://checkout.paycom.uz/bT01ODdmNzJjNzJjYWMwZDE2MmM3MjJhZTI7YWMub3JkZXJfaWQ9MTk3O2E9NTAw',
    );
    expect(
      paymeCheckoutUrl({ environment: 'sandbox', merchantId: 'm', orderId: 'o', amountTiyin: 1n }),
    ).toMatch(/^https:\/\/test\.paycom\.uz\//);
  });

  it('reads stored credentials and refuses anything malformed', () => {
    expect(parsePaymeCredentials('{"merchantId":"m","key":"k"}')).toEqual({
      merchantId: 'm',
      key: 'k',
      login: 'Paycom',
    });
    expect(parsePaymeCredentials('{"merchantId":"m"}')).toBeNull();
    expect(parsePaymeCredentials('not json')).toBeNull();
    expect(parsePaymeCredentials(null)).toBeNull();
  });
});

// Each call is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg('@mezon/cloud - Payme Merchant API', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
  const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const KEY = 'test-payme-key-of-the-first-shop-0001';
  const OTHER_KEY = 'test-payme-key-of-the-other-shop-0002';
  const actor = { id: 'test', name: 'Test' };
  const basic = (key: string) => `Basic ${Buffer.from(`Paycom:${key}`).toString('base64')}`;
  let rpcId = 0;
  const call = async (
    method: string,
    params: Record<string, unknown>,
    over: { org?: string; key?: string; contentType?: string } = {},
  ) => {
    const id = ++rpcId;
    const res = await server.inject({
      method: 'POST',
      url: `/api/v1/payments/payme/${over.org ?? ORG}`,
      headers: {
        'content-type': over.contentType ?? 'text/json; charset=UTF-8',
        authorization: basic(over.key ?? KEY),
      },
      payload: JSON.stringify({ method, params, id }),
    });
    // Payme treats anything but 200 as a system error.
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      result?: Record<string, unknown>;
      error?: { code: number; data?: string };
      id: number;
    }>();
    expect(body.id).toBe(id);
    return body;
  };
  const place = (organizationId = ORG, paymentMethod: 'payme' | 'cash' = 'payme') =>
    orders.place({
      organizationId,
      storeId: STORE,
      source: 'customer',
      actor: { kind: 'customer', id: 'u1' },
      customerPhone: '+998901234567',
      pickup: { lat: 40.1, lon: 67.84 },
      drop: { lat: 40.11, lon: 67.84 },
      goodsTotalTiyin: 8_500_000n,
      paymentMethod,
    });
  // 85 000 so'm of goods and 7 000 so'm of delivery.
  const AMOUNT = 9_200_000;
  let txNo = 0;
  const newTxId = () => `5305e3bab097f420a62c${String(++txNo).padStart(4, '0')}`;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-payme-app-password-123456789';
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
      secretBox: new SecretBox('test-settings-secret-key-0123456789abcdef'),
      cacheTtlMs: 0,
    });
    orders = new DeliveryOrderService({
      store: new CloudDeliveryStore(appConn.pool, () => idGen.nextId()),
      settings,
      clock,
    });
    server = Fastify();
    registerPaymeRoutes(server, {
      payme: new PaymeMerchantApi({
        store: new CloudPaymentStore(appConn.pool, () => idGen.nextId()),
        settings,
        clock,
      }),
    });
    await server.ready();
    for (const [id, key] of [
      [ORG, KEY],
      [OTHER, OTHER_KEY],
    ] as const) {
      const scope = { kind: 'organization', id } as const;
      await settings.set({ key: MODULE_SETTINGS.delivery.key, scope, value: true, actor });
      await settings.setSecret({
        key: paymentSecretKey('payme', 'sandbox'),
        scope,
        value: JSON.stringify({ merchantId: `merchant-${id.slice(-4)}`, key }),
        actor,
      });
    }
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('answers nobody until the merchant switches Payme on', async () => {
    const order = await place();
    const check = { amount: AMOUNT, account: { order_id: order.id } };
    expect((await call('CheckPerformTransaction', check)).error?.code).toBe(-32504);
    for (const id of [ORG, OTHER]) {
      await settings.set({
        key: PAYMENT_SETTINGS.payme.enabled.key,
        scope: { kind: 'organization', id },
        value: true,
        actor,
      });
    }
    expect((await call('CheckPerformTransaction', check)).result).toEqual({ allow: true });
  });

  it('refuses a wrong key, a missing key and the key of another merchant', async () => {
    const order = await place();
    const check = { amount: AMOUNT, account: { order_id: order.id } };
    expect((await call('CheckPerformTransaction', check, { key: 'wrong' })).error?.code).toBe(
      -32504,
    );
    // The other shop's key is valid, but not here.
    expect((await call('CheckPerformTransaction', check, { key: OTHER_KEY })).error?.code).toBe(
      -32504,
    );
    expect((await call('CheckPerformTransaction', check, { org: 'not-a-uuid' })).error?.code).toBe(
      -32504,
    );
    const noAuth = await server.inject({
      method: 'POST',
      url: `/api/v1/payments/payme/${ORG}`,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ method: 'CheckPerformTransaction', params: check, id: 1 }),
    });
    expect(noAuth.json()).toMatchObject({ error: { code: -32504 } });
  });

  it('checks the order and the amount (sandbox: wrong amount, missing account)', async () => {
    const order = await place();
    const account = { order_id: order.id };
    expect(
      (await call('CheckPerformTransaction', { amount: AMOUNT - 1, account })).error?.code,
    ).toBe(-31001);
    const missing = await call('CheckPerformTransaction', {
      amount: AMOUNT,
      account: { order_id: '01940000-0000-7000-8000-00000000ffff' },
    });
    expect(missing.error).toMatchObject({ code: -31050, data: 'order_id' });
    expect(
      (await call('CheckPerformTransaction', { amount: AMOUNT, account: { order_id: '197' } }))
        .error?.code,
    ).toBe(-31050);
    // An order of another merchant does not exist here.
    const foreign = await place(OTHER);
    expect(
      (
        await call('CreateTransaction', {
          id: newTxId(),
          time: Number(now),
          amount: AMOUNT,
          account: { order_id: foreign.id },
        })
      ).error?.code,
    ).toBe(-31050);
    // A cash order is not paid through Payme.
    const cash = await place(ORG, 'cash');
    expect(
      (await call('CheckPerformTransaction', { amount: AMOUNT, account: { order_id: cash.id } }))
        .error?.code,
    ).toBe(-31051);
  });

  it('creates, performs and reports a payment; repeated calls get the first answer', async () => {
    const order = await place();
    const id = newTxId();
    const create = { id, time: Number(now), amount: AMOUNT, account: { order_id: order.id } };
    const created = await call('CreateTransaction', create);
    expect(created.result).toMatchObject({ state: 1, create_time: Number(now) });
    now += 5_000n;
    expect((await call('CreateTransaction', create)).result).toEqual(created.result);
    // The order is a one-time invoice: a second transaction cannot be opened for it.
    const second = await call('CreateTransaction', { ...create, id: newTxId() });
    expect(second.error?.code).toBeLessThanOrEqual(-31050);
    expect(second.error?.code).toBeGreaterThanOrEqual(-31099);

    const performed = await call('PerformTransaction', { id });
    expect(performed.result).toEqual({
      transaction: created.result?.transaction,
      perform_time: Number(now),
      state: 2,
    });
    now += 5_000n;
    expect((await call('PerformTransaction', { id })).result).toEqual(performed.result);
    expect((await call('CheckTransaction', { id })).result).toEqual({
      create_time: created.result?.create_time,
      perform_time: performed.result?.perform_time,
      cancel_time: 0,
      transaction: created.result?.transaction,
      state: 2,
      reason: null,
    });
    // A paid order cannot be paid again.
    expect(
      (await call('CheckPerformTransaction', { amount: AMOUNT, account: { order_id: order.id } }))
        .error?.code,
    ).toBe(-31099);

    const statement = await call('GetStatement', { from: Number(now) - 60_000, to: Number(now) });
    const rows = statement.result?.transactions as { id: string; state: number; amount: number }[];
    expect(rows.find((r) => r.id === id)).toMatchObject({
      state: 2,
      amount: AMOUNT,
      account: { order_id: order.id },
    });
    expect((await call('GetStatement', { from: 1, to: 2 })).result).toEqual({ transactions: [] });
  });

  it('cancels before and after payment, and not after the goods are handed over', async () => {
    const waiting = await place();
    const a = newTxId();
    await call('CreateTransaction', {
      id: a,
      time: Number(now),
      amount: AMOUNT,
      account: { order_id: waiting.id },
    });
    const cancelled = await call('CancelTransaction', { id: a, reason: 3 });
    expect(cancelled.result).toMatchObject({ state: -1, cancel_time: Number(now) });
    expect((await call('CancelTransaction', { id: a, reason: 3 })).result).toEqual(
      cancelled.result,
    );
    expect((await call('CheckTransaction', { id: a })).result).toMatchObject({
      state: -1,
      reason: 3,
    });
    expect((await call('PerformTransaction', { id: a })).error?.code).toBe(-31008);
    // After a cancellation the order can be paid again with a new transaction.
    const b = newTxId();
    expect(
      (
        await call('CreateTransaction', {
          id: b,
          time: Number(now),
          amount: AMOUNT,
          account: { order_id: waiting.id },
        })
      ).result,
    ).toMatchObject({ state: 1 });
    await call('PerformTransaction', { id: b });
    // Paid, goods not handed over yet: a refund is possible.
    expect((await call('CancelTransaction', { id: b, reason: 5 })).result).toMatchObject({
      state: -2,
    });

    // Paid and delivered: the transaction cannot be cancelled by a call.
    const done = await place();
    const c = newTxId();
    await call('CreateTransaction', {
      id: c,
      time: Number(now),
      amount: AMOUNT,
      account: { order_id: done.id },
    });
    await call('PerformTransaction', { id: c });
    const merchant = { kind: 'merchant', id: 'm1' } as const;
    for (const to of ['accepted', 'preparing', 'ready', 'on_the_way', 'delivered'] as const) {
      await orders.move({
        organizationId: ORG,
        orderId: done.id,
        to,
        actor: merchant,
        prepMinutes: 10,
      });
    }
    expect((await call('CancelTransaction', { id: c, reason: 5 })).error?.code).toBe(-31007);
    expect((await call('CancelTransaction', { id: newTxId(), reason: 1 })).error?.code).toBe(
      -31003,
    );
  });

  it('cancels a transaction that was not paid within 12 hours', async () => {
    const order = await place();
    const id = newTxId();
    await call('CreateTransaction', {
      id,
      time: Number(now),
      amount: AMOUNT,
      account: { order_id: order.id },
    });
    now += 43_200_001n;
    expect((await call('PerformTransaction', { id })).error?.code).toBe(-31008);
    // The cancellation was kept although the call was refused.
    expect((await call('CheckTransaction', { id })).result).toMatchObject({ state: -1, reason: 4 });
  });

  it('gives exactly one of two simultaneous transactions the order', async () => {
    const order = await place();
    const create = (id: string) =>
      call('CreateTransaction', {
        id,
        time: Number(now),
        amount: AMOUNT,
        account: { order_id: order.id },
      });
    const results = await Promise.all([create(newTxId()), create(newTxId())]);
    expect(results.filter((r) => r.result)).toHaveLength(1);
    expect(results.find((r) => r.error)?.error?.code).toBe(-31099);
  });

  it('speaks the protocol: unknown method, bad parameters, broken JSON, wrong HTTP method', async () => {
    expect((await call('PayNow', {})).error).toMatchObject({ code: -32601, data: 'PayNow' });
    expect((await call('PerformTransaction', {})).error?.code).toBe(-32600);
    expect(
      (await call('CheckPerformTransaction', { amount: 1.5, account: { order_id: 'x' } })).error
        ?.code,
    ).toBe(-32600);
    const broken = await server.inject({
      method: 'POST',
      url: `/api/v1/payments/payme/${ORG}`,
      headers: { 'content-type': 'text/json', authorization: basic(KEY) },
      payload: '{"method": ',
    });
    expect(broken.statusCode).toBe(200);
    expect(broken.json()).toMatchObject({ error: { code: -32700 } });
    const get = await server.inject({ method: 'GET', url: `/api/v1/payments/payme/${ORG}` });
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({ error: { code: -32300 } });
  });

  it('accepts live calls only from the addresses Payme names', async () => {
    const order = await place();
    const check = { amount: AMOUNT, account: { order_id: order.id } };
    const platform = { kind: 'platform', id: null } as const;
    await settings.setSecret({
      key: paymentSecretKey('payme', 'live'),
      scope: { kind: 'organization', id: ORG },
      value: JSON.stringify({
        merchantId: 'live-merchant',
        key: 'live-key-0000000000000000000000000003',
      }),
      actor,
    });
    await settings.set({
      key: PAYMENT_SETTINGS.payme.environment.key,
      scope: platform,
      value: 'live',
      actor,
    });
    // The sandbox key does not open the live environment.
    expect((await call('CheckPerformTransaction', check)).error?.code).toBe(-32504);
    const live = { key: 'live-key-0000000000000000000000000003' };
    // The test client is 127.0.0.1, which is not Payme.
    expect((await call('CheckPerformTransaction', check, live)).error?.code).toBe(-32504);
    await settings.set({
      key: PAYME_SETTINGS.allowedIps.key,
      scope: platform,
      value: ['127.0.0.1'],
      actor,
    });
    expect((await call('CheckPerformTransaction', check, live)).result).toEqual({ allow: true });
  });
});
