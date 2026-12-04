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
import { registerClickRoutes } from './click-routes.js';
import {
  ClickShopApi,
  clickAmountToTiyin,
  clickCheckoutUrl,
  clickSignature,
  parseClickCredentials,
} from './click-shop.js';
import { PAYMENT_SETTINGS, paymentSecretKey } from './payment-settings.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describe('@mezon/cloud - Click signature, amount and pay address', () => {
  const base = {
    click_trans_id: '555',
    service_id: '777',
    merchant_trans_id: 'order-1',
    amount: '1000.5',
    sign_time: '2026-12-04 10:00:00',
  };

  it('signs Prepare and Complete by the two documented formulas', () => {
    // md5(click_trans_id + service_id + SECRET + merchant_trans_id + amount + action + sign_time)
    expect(clickSignature({ ...base, action: '0' }, 'S')).toBe('9403e954d79646a9f49761bac27d24db');
    // Prepare ignores a stray merchant_prepare_id; Complete covers it.
    expect(clickSignature({ ...base, action: '0', merchant_prepare_id: '9' }, 'S')).toBe(
      '9403e954d79646a9f49761bac27d24db',
    );
    // md5(... + merchant_trans_id + merchant_prepare_id + amount + action + sign_time)
    expect(clickSignature({ ...base, action: '1', merchant_prepare_id: '9' }, 'S')).toBe(
      '05176dc4f868c76b93f9ed62d6d17ba1',
    );
    expect(clickSignature({ ...base, action: '0' }, 'S')).toMatch(/^[0-9a-f]{32}$/);
    expect(clickSignature({ ...base, action: '0' }, 'S')).not.toBe(
      clickSignature({ ...base, action: '0' }, 'T'),
    );
  });

  it("turns so'm into tiyin without floats", () => {
    expect(clickAmountToTiyin('1000')).toBe(100_000n);
    expect(clickAmountToTiyin('1000.5')).toBe(100_050n);
    expect(clickAmountToTiyin('92000.00')).toBe(9_200_000n);
    expect(clickAmountToTiyin('0.01')).toBe(1n);
    for (const bad of ['', '-1', '1.234', '1e3', 'abc', '1,5', ' 1']) {
      expect(clickAmountToTiyin(bad)).toBeNull();
    }
  });

  it('builds the pay address and reads credentials', () => {
    const url = new URL(
      clickCheckoutUrl({
        credentials: { serviceId: '777', merchantId: '42', merchantUserId: undefined },
        orderId: 'o-1',
        amountTiyin: 9_200_050n,
        returnUrl: 'https://example.test/back',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://my.click.uz/services/pay/');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      service_id: '777',
      merchant_id: '42',
      amount: '92000.50',
      transaction_param: 'o-1',
      return_url: 'https://example.test/back',
    });
    expect(parseClickCredentials('{"serviceId":777,"merchantId":"42","secretKey":"s"}')).toEqual({
      serviceId: '777',
      merchantId: '42',
      secretKey: 's',
    });
    expect(parseClickCredentials('{"serviceId":777,"merchantId":"42"}')).toBeNull();
    expect(parseClickCredentials('nope')).toBeNull();
    expect(parseClickCredentials(null)).toBeNull();
  });
});

// Each call is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg('@mezon/cloud - Click SHOP API', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  let payments: CloudPaymentStore;
  const idGen = new DeterministicUuidV7Generator();
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(1_796_000_000_000n) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
  const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const SECRET = 'test-click-secret-of-the-first-shop';
  const OTHER_SECRET = 'test-click-secret-of-the-other-shop';
  const actor = { id: 'test', name: 'Test' };
  let clickNo = 1000;
  const newClickId = () => String(++clickNo);
  // 85 000 so'm of goods and 7 000 so'm of delivery.
  const AMOUNT = '92000';

  const post = async (
    name: 'prepare' | 'complete',
    fields: Record<string, string> & { click_trans_id: string; merchant_trans_id: string },
    over: { org?: string; secret?: string; sign?: string; serviceId?: string } = {},
  ) => {
    const f = {
      service_id: over.serviceId ?? '777',
      click_paydoc_id: '1',
      amount: AMOUNT,
      action: name === 'prepare' ? '0' : '1',
      error: '0',
      error_note: 'Success',
      sign_time: '2026-12-04 10:00:00',
      ...fields,
    };
    const sign_string = over.sign ?? clickSignature(f, over.secret ?? SECRET);
    const res = await server.inject({
      method: 'POST',
      url: `/api/v1/payments/click/${over.org ?? ORG}/${name}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ ...f, sign_string }).toString(),
    });
    expect(res.statusCode).toBe(200);
    return res.json<Record<string, string | number>>();
  };
  const place = (organizationId = ORG, paymentMethod: 'click' | 'cash' = 'click') =>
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
  const prepared = async () => {
    const order = await place();
    const click_trans_id = newClickId();
    const answer = await post('prepare', { click_trans_id, merchant_trans_id: order.id });
    expect(answer.error).toBe(0);
    return { order, click_trans_id, prepareId: String(answer.merchant_prepare_id) };
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-click-app-password-123456789';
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
    payments = new CloudPaymentStore(appConn.pool, () => idGen.nextId());
    server = Fastify();
    registerClickRoutes(server, { click: new ClickShopApi({ store: payments, settings, clock }) });
    await server.ready();
    for (const [id, secretKey] of [
      [ORG, SECRET],
      [OTHER, OTHER_SECRET],
    ] as const) {
      const scope = { kind: 'organization', id } as const;
      await settings.set({ key: MODULE_SETTINGS.delivery.key, scope, value: true, actor });
      await settings.setSecret({
        key: paymentSecretKey('click', 'sandbox'),
        scope,
        value: JSON.stringify({ serviceId: '777', merchantId: '42', secretKey }),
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

  it('answers nobody until the merchant switches Click on', async () => {
    const order = await place();
    const fields = { click_trans_id: newClickId(), merchant_trans_id: order.id };
    expect((await post('prepare', fields)).error).toBe(-1);
    for (const id of [ORG, OTHER]) {
      await settings.set({
        key: PAYMENT_SETTINGS.click.enabled.key,
        scope: { kind: 'organization', id },
        value: true,
        actor,
      });
    }
    const ok = await post('prepare', fields);
    expect(ok).toMatchObject({
      click_trans_id: fields.click_trans_id,
      merchant_trans_id: order.id,
      error: 0,
      error_note: 'Success',
    });
    expect(Number.isInteger(ok.merchant_prepare_id)).toBe(true);
  });

  it('refuses a wrong signature, the secret of another merchant and a foreign service', async () => {
    const order = await place();
    const fields = { click_trans_id: newClickId(), merchant_trans_id: order.id };
    expect((await post('prepare', fields, { secret: 'wrong' })).error).toBe(-1);
    expect((await post('prepare', fields, { secret: OTHER_SECRET })).error).toBe(-1);
    expect((await post('prepare', fields, { sign: 'f'.repeat(32) })).error).toBe(-1);
    expect((await post('prepare', fields, { serviceId: '778' })).error).toBe(-1);
    expect((await post('prepare', fields, { org: 'not-a-uuid' })).error).toBe(-1);
    // A changed amount no longer matches the signature made for the old one.
    const signed = clickSignature(
      {
        ...fields,
        service_id: '777',
        amount: AMOUNT,
        action: '0',
        sign_time: '2026-12-04 10:00:00',
      },
      SECRET,
    );
    expect((await post('prepare', { ...fields, amount: '1' }, { sign: signed })).error).toBe(-1);
    // A form without the fields is a broken request.
    const empty = await server.inject({
      method: 'POST',
      url: `/api/v1/payments/click/${ORG}/prepare`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'a=1',
    });
    expect(empty.json()).toMatchObject({ error: -8 });
  });

  it('checks the order and the amount on Prepare', async () => {
    const order = await place();
    const id = () => ({ click_trans_id: newClickId(), merchant_trans_id: order.id });
    expect((await post('prepare', { ...id(), amount: '91999.99' })).error).toBe(-2);
    expect((await post('prepare', { ...id(), amount: 'abc' })).error).toBe(-2);
    expect((await post('prepare', { ...id(), merchant_trans_id: 'no-such-order' })).error).toBe(-5);
    // An order of the other shop is not found here.
    const foreign = await place(OTHER);
    expect((await post('prepare', { ...id(), merchant_trans_id: foreign.id })).error).toBe(-5);
    // A cash order is not paid through Click.
    const cash = await place(ORG, 'cash');
    expect(
      (await post('prepare', { ...id(), merchant_trans_id: cash.id, amount: '92000' })).error,
    ).toBe(-5);
    // Complete sent to the Prepare address.
    expect((await post('prepare', { ...id(), action: '1', merchant_prepare_id: '1' })).error).toBe(
      -3,
    );
  });

  it('pays an order: Prepare, Complete, and both are safe to repeat', async () => {
    const { order, click_trans_id, prepareId } = await prepared();
    const fields = { click_trans_id, merchant_trans_id: order.id };
    // Click repeats Prepare when it did not get the answer: same id back.
    expect((await post('prepare', fields)).merchant_prepare_id).toBe(Number(prepareId));
    expect(await payments.isOrderPaid(ORG, order.id)).toBe(false);

    const done = await post('complete', { ...fields, merchant_prepare_id: prepareId });
    expect(done).toMatchObject({ error: 0, merchant_confirm_id: Number(prepareId) });
    expect(await payments.isOrderPaid(ORG, order.id)).toBe(true);

    expect((await post('complete', { ...fields, merchant_prepare_id: prepareId })).error).toBe(-4);
    expect((await post('prepare', fields)).error).toBe(-4);
    // A second payment for a paid order is refused.
    expect(
      (await post('prepare', { click_trans_id: newClickId(), merchant_trans_id: order.id })).error,
    ).toBe(-4);
  });

  it('refuses a Complete that does not match its Prepare', async () => {
    const { order, click_trans_id, prepareId } = await prepared();
    const fields = { click_trans_id, merchant_trans_id: order.id };
    expect((await post('complete', { ...fields, merchant_prepare_id: '999999' })).error).toBe(-6);
    expect(
      (
        await post('complete', {
          ...fields,
          click_trans_id: newClickId(),
          merchant_prepare_id: prepareId,
        })
      ).error,
    ).toBe(-6);
    expect(
      (await post('complete', { ...fields, merchant_prepare_id: prepareId, amount: '1' })).error,
    ).toBe(-2);
    // The prepare id of the other shop does not open a payment here.
    expect(
      (
        await post(
          'complete',
          { ...fields, merchant_prepare_id: prepareId },
          { org: OTHER, secret: OTHER_SECRET },
        )
      ).error,
    ).toBe(-6);
    expect(await payments.isOrderPaid(ORG, order.id)).toBe(false);
  });

  it('annuls the payment when Click reports a failed charge', async () => {
    const { order, click_trans_id, prepareId } = await prepared();
    const fields = { click_trans_id, merchant_trans_id: order.id, merchant_prepare_id: prepareId };
    expect((await post('complete', { ...fields, error: '-5017' })).error).toBe(-9);
    // Annulled for good: a later Complete without an error does not pay it.
    expect((await post('complete', fields)).error).toBe(-9);
    expect(await payments.isOrderPaid(ORG, order.id)).toBe(false);
    // The customer may try again, with a new Click transaction.
    const again = await post('prepare', {
      click_trans_id: newClickId(),
      merchant_trans_id: order.id,
    });
    expect(again.error).toBe(0);
  });

  it('lets only the newest attempt be completed for an order', async () => {
    const first = await prepared();
    const secondId = newClickId();
    const second = await post('prepare', {
      click_trans_id: secondId,
      merchant_trans_id: first.order.id,
    });
    expect(second.error).toBe(0);
    expect(
      (
        await post('complete', {
          click_trans_id: first.click_trans_id,
          merchant_trans_id: first.order.id,
          merchant_prepare_id: first.prepareId,
        })
      ).error,
    ).toBe(-9);
    expect(
      (
        await post('complete', {
          click_trans_id: secondId,
          merchant_trans_id: first.order.id,
          merchant_prepare_id: String(second.merchant_prepare_id),
        })
      ).error,
    ).toBe(0);
    expect(await payments.isOrderPaid(ORG, first.order.id)).toBe(true);
  });

  it('pays once when the same Complete arrives twice at the same moment', async () => {
    const { order, click_trans_id, prepareId } = await prepared();
    const fields = { click_trans_id, merchant_trans_id: order.id, merchant_prepare_id: prepareId };
    const answers = await Promise.all([post('complete', fields), post('complete', fields)]);
    expect(answers.map((a) => a.error).sort()).toEqual([-4, 0]);
    expect(await payments.isOrderPaid(ORG, order.id)).toBe(true);
  });
});
