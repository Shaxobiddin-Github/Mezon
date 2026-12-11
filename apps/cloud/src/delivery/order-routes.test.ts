import {
  type BranchRow,
  CloudDeliveryStore,
  CloudDispatchStore,
  CloudLedgerStore,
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
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { afterAll, beforeAll, expect, it, describe } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { checkoutLinkFor } from '../payments/checkout.js';
import { PAYMENT_SETTINGS, paymentSecretKey } from '../payments/payment-settings.js';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SecretBox } from '../settings/secret-box.js';
import { SettingsService } from '../settings/settings-service.js';
import { DispatchService } from './dispatch-service.js';
import { DISPATCH_SETTINGS } from './dispatch-settings.js';
import { LedgerService } from './ledger.js';
import { createOrderFlow } from './order-flow.js';
import { registerDeliveryOrderRoutes } from './order-routes.js';
import { DeliveryOrderService } from './order-service.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

type OrderJson = Record<string, unknown> & {
  id: string;
  status: string;
  createdAtMs: number;
  prepMinutes: number | null;
  nextStatuses: string[];
};
interface Answer {
  code?: string;
  status?: string;
  paid?: boolean;
  url?: string | null;
  payableTiyin?: string;
  order?: OrderJson;
  orders?: OrderJson[];
  history?: { toStatus: string }[];
  nextBefore?: string | null;
}
const idsOf = (a: Answer) => (a.orders ?? []).map((o) => o.id);

// Each call is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg("@mezon/cloud - delivery orders, the merchant's routes", { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  let dispatch: DispatchService;
  let ledgerStore: CloudLedgerStore;
  let payments: CloudPaymentStore;
  const flowErrors: unknown[] = [];
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
  const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
  const STORE = '01940000-0000-7000-8000-00000000cccc';
  const USER = '01940000-0000-7000-8000-00000000dddd';
  const BASE = '/api/v1/admin/delivery/orders';
  const actor = { id: 'test', name: 'Test' };

  const call = async (
    method: 'GET' | 'POST',
    url: string,
    payload?: unknown,
    org: string | null = ORG,
  ) => {
    const res = await server.inject({
      method,
      url,
      headers: org ? { 'x-test-org': org } : {},
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    return { status: res.statusCode, body: res.json<Answer>() };
  };
  const body = (over: Record<string, unknown> = {}) => ({
    storeId: STORE,
    customerPhone: '+998901234567',
    customerName: 'Ali',
    drop: { lat: 40.11, lon: 67.84 },
    dropAddress: "Navoiy ko'chasi 5",
    goodsTotalTiyin: '8500000',
    ...over,
  });
  const place = async (over: Record<string, unknown> = {}, org: string = ORG) => {
    const res = await call('POST', BASE, body(over), org);
    expect(res.status).toBe(201);
    if (!res.body.order) throw new Error('no order in the answer');
    return res.body.order;
  };
  const move = (id: string, payload: Record<string, unknown>, org: string = ORG) =>
    call('POST', `${BASE}/${id}/move`, payload, org);

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-order-routes-app-password-12345';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    const nextId = () => idGen.nextId();
    settings = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, nextId),
      registry: createSettingsRegistry(),
      clock,
      secretBox: new SecretBox('test-settings-secret-key-0123456789abcdef'),
      cacheTtlMs: 0,
    });
    const deliveryStore = new CloudDeliveryStore(appConn.pool, nextId);
    dispatch = new DispatchService({
      store: new CloudDispatchStore(appConn.pool, nextId),
      orders: deliveryStore,
      settings,
      clock,
    });
    ledgerStore = new CloudLedgerStore(appConn.pool, nextId);
    payments = new CloudPaymentStore(appConn.pool, nextId);
    server = Fastify();
    server.decorateRequest('user', undefined);
    registerDeliveryOrderRoutes(server, {
      // The real check is the cabinet token; here the organization comes from a header.
      requireAdminAuth: async (req: FastifyRequest, reply: FastifyReply) => {
        const org = req.headers['x-test-org'];
        if (typeof org !== 'string') return reply.code(401).send({ error: 'Unauthorized' });
        req.user = { org: org as UuidV7, sub: USER, role: 'owner' } as NonNullable<
          FastifyRequest['user']
        >;
      },
      branches: {
        getBranch: (organizationId, storeId) =>
          Promise.resolve(
            storeId === STORE
              ? ({
                  storeId,
                  organizationId,
                  regionId: null,
                  lat: 40.1,
                  lon: 67.84,
                } as unknown as BranchRow)
              : null,
          ),
      },
      payments: {
        link: (order) => checkoutLinkFor(settings, order),
        isPaid: (organizationId, orderId) => payments.isOrderPaid(organizationId, orderId),
      },
      orders: new DeliveryOrderService({
        store: deliveryStore,
        settings,
        clock,
        isPaid: (organizationId, orderId) => payments.isOrderPaid(organizationId, orderId),
        onMoved: createOrderFlow({
          dispatch,
          settings,
          ledger: new LedgerService({ store: ledgerStore, settings, clock }),
          onError: (err) => flowErrors.push(err),
        }),
      }),
    });
    await server.ready();
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('needs a token, and takes no order while the delivery module is off', async () => {
    expect((await call('GET', BASE, undefined, null)).status).toBe(401);
    const off = await call('POST', BASE, body());
    expect(off).toMatchObject({ status: 404, body: { code: 'DELIVERY_NOT_AVAILABLE' } });
    for (const id of [ORG, OTHER]) {
      await settings.set({
        key: MODULE_SETTINGS.delivery.key,
        scope: { kind: 'organization', id },
        value: true,
        actor,
      });
    }
  });

  it('places an order from the branch, with the price the server counted', async () => {
    const order = await place({ pickup: undefined });
    expect(order).toMatchObject({
      status: 'new',
      source: 'cashier',
      storeId: STORE,
      // The pick-up point is the branch profile's.
      pickup: { lat: 40.1, lon: 67.84 },
      drop: { lat: 40.11, lon: 67.84 },
      customerName: 'Ali',
      goodsTotalTiyin: '8500000',
      deliveryFeeTiyin: '700000',
      payableTiyin: '9200000',
      paymentMethod: 'cash',
      nextStatuses: ['accepted', 'cancelled'],
    });
    const seen = await call('GET', `${BASE}/${order.id}`);
    expect(seen.body.history).toMatchObject([
      { fromStatus: null, toStatus: 'new', actorKind: 'merchant', actorId: USER },
    ]);
  });

  it('refuses a broken request, an unknown branch and an address without a price', async () => {
    expect((await call('POST', BASE, body({ goodsTotalTiyin: '8.5' }))).status).toBe(400);
    expect((await call('POST', BASE, body({ customerPhone: '901234567' }))).status).toBe(400);
    // The client cannot name the pick-up point or the price.
    expect((await call('POST', BASE, body({ pickup: { lat: 1, lon: 1 } }))).status).toBe(400);
    expect((await call('POST', BASE, body({ deliveryFeeTiyin: '0' }))).status).toBe(400);
    expect(
      await call('POST', BASE, body({ storeId: '01940000-0000-7000-8000-00000000eeee' })),
    ).toMatchObject({ status: 404, body: { code: 'STORE_NOT_FOUND' } });
    expect(await call('POST', BASE, body({ drop: undefined }))).toMatchObject({
      status: 422,
      body: { code: 'DELIVERY_FEE_UNKNOWN' },
    });
  });

  it('shows a merchant only its own orders', async () => {
    const mine = await place();
    const theirs = await place({}, OTHER);
    expect((await call('GET', `${BASE}/${theirs.id}`)).status).toBe(404);
    expect(await move(theirs.id, { to: 'accepted' })).toMatchObject({
      status: 404,
      body: { code: 'ORDER_NOT_FOUND' },
    });
    expect((await call('GET', `${BASE}/not-a-uuid`)).status).toBe(404);
    const list = await call('GET', BASE);
    const ids = idsOf(list.body);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    const other = await call('GET', BASE, undefined, OTHER);
    expect(idsOf(other.body)).toEqual([theirs.id]);
  });

  it('lists newest first, by status, page by page', async () => {
    now += 1000n;
    const a = await place();
    now += 1000n;
    const b = await place();
    expect((await move(b.id, { to: 'accepted' })).status).toBe(200);
    const page = await call('GET', `${BASE}?limit=1`);
    expect(idsOf(page.body)).toEqual([b.id]);
    expect(page.body.nextBefore).toBe(String(b.createdAtMs));
    const next = await call('GET', `${BASE}?limit=1&before=${String(page.body.nextBefore)}`);
    expect(idsOf(next.body)).toEqual([a.id]);
    const accepted = await call('GET', `${BASE}?status=accepted,preparing`);
    expect(idsOf(accepted.body)).toEqual([b.id]);
    expect((await call('GET', `${BASE}?status=flying`)).status).toBe(400);
    expect((await call('GET', `${BASE}?storeId=${STORE}&limit=200`)).status).toBe(200);
  });

  it('walks an order to the end; each step starts what follows it', async () => {
    const order = await place();
    const id = order.id;
    // Nobody searches for a courier before the merchant accepts.
    expect(await dispatch.get(id)).toBeNull();
    expect((await move(id, { to: 'accepted' })).body.order?.status).toBe('accepted');
    expect(await dispatch.get(id)).not.toBeNull();

    expect(await move(id, { to: 'preparing' })).toMatchObject({
      status: 400,
      body: { code: 'PREP_TIME_REQUIRED' },
    });
    expect(await move(id, { to: 'preparing', prepMinutes: 7 })).toMatchObject({
      status: 400,
      body: { code: 'PREP_TIME_NOT_OFFERED' },
    });
    expect((await move(id, { to: 'preparing', prepMinutes: 15 })).body.order?.prepMinutes).toBe(15);
    // A step that is not on the map is a conflict, and the answer carries the order as it is.
    expect(await move(id, { to: 'delivered' })).toMatchObject({
      status: 409,
      body: { code: 'TRANSITION_NOT_ALLOWED', order: { status: 'preparing' } },
    });
    expect((await move(id, { to: 'ready' })).status).toBe(200);
    // No platform courier took it, so the merchant's own courier carries it.
    const road = await move(id, { to: 'on_the_way' });
    expect(road.body.order).toMatchObject({ status: 'on_the_way', courierKind: 'own' });
    expect((await move(id, { to: 'delivered' })).status).toBe(200);
    // The customer's cash is in the journal, and the search is over.
    expect(await ledgerStore.balance('customer', null)).toBe(-9_200_000n);
    expect(await ledgerStore.totalOfAllLines()).toBe(0n);
    expect((await dispatch.get(id))?.state).toBe('finished');
    expect((await move(id, { to: 'closed' })).body.order?.nextStatuses).toEqual([]);

    const seen = await call('GET', `${BASE}/${id}`);
    expect((seen.body.history ?? []).map((t) => t.toStatus)).toEqual([
      'new',
      'accepted',
      'preparing',
      'ready',
      'on_the_way',
      'delivered',
      'closed',
    ]);
    expect(flowErrors).toEqual([]);
  });

  it('cancels with a ready reason only, and ends the courier search', async () => {
    const order = await place();
    const id = order.id;
    await move(id, { to: 'accepted' });
    expect((await move(id, { to: 'cancelled' })).body.code).toBe('CANCEL_REASON_REQUIRED');
    expect((await move(id, { to: 'cancelled', cancelReason: 'because' })).body.code).toBe(
      'CANCEL_REASON_UNKNOWN',
    );
    const cancelled = await move(id, { to: 'cancelled', cancelReason: 'out_of_stock' });
    expect(cancelled.body.order).toMatchObject({
      status: 'cancelled',
      cancelReason: 'out_of_stock',
    });
    expect((await dispatch.get(id))?.state).toBe('cancelled');
    expect((await move(id, { to: 'accepted' })).status).toBe(409);
  });

  it('starts the search where the setting says, by the kind of the order', async () => {
    const parcel = await place({ kind: 'parcel' });
    // A parcel is searched for at once.
    expect(await dispatch.get(parcel.id)).not.toBeNull();
    await settings.set({
      key: DISPATCH_SETTINGS.startStatusByKind.key,
      scope: { kind: 'organization', id: ORG },
      value: { default: 'ready' },
      actor,
    });
    const goods = await place();
    const id = goods.id;
    await move(id, { to: 'accepted' });
    await move(id, { to: 'preparing', prepMinutes: 10 });
    expect(await dispatch.get(id)).toBeNull();
    await move(id, { to: 'ready' });
    expect(await dispatch.get(id)).not.toBeNull();
    expect(flowErrors).toEqual([]);
  });

  it('gives the pay address of an online order and holds the order until it is paid', async () => {
    const cash = await place();
    expect((await call('GET', `${BASE}/${cash.id}/pay-link`)).body).toMatchObject({
      status: 'cash',
      url: null,
      payableTiyin: '9200000',
    });

    const order = await place({ paymentMethod: 'payme' });
    const link = () => call('GET', `${BASE}/${order.id}/pay-link`);
    // The merchant has not set Payme up yet.
    expect((await link()).body).toMatchObject({ status: 'unavailable', url: null, paid: false });
    const scope = { kind: 'organization', id: ORG } as const;
    await settings.set({ key: PAYMENT_SETTINGS.payme.enabled.key, scope, value: true, actor });
    await settings.setSecret({
      key: paymentSecretKey('payme', 'sandbox'),
      scope,
      value: JSON.stringify({ merchantId: 'merchant-1', key: 'test-payme-key-0001' }),
      actor,
    });
    const ready = (await link()).body;
    expect(ready).toMatchObject({ status: 'ok', paid: false, payableTiyin: '9200000' });
    const packed = String(ready.url).replace('https://test.paycom.uz/', '');
    expect(Buffer.from(packed, 'base64').toString()).toBe(
      `m=merchant-1;ac.order_id=${order.id};a=9200000`,
    );
    // The key itself never travels.
    expect(JSON.stringify(ready)).not.toContain('test-payme-key-0001');
    expect((await call('GET', `${BASE}/${order.id}/pay-link`, undefined, OTHER)).status).toBe(404);

    // Not paid: the merchant cannot accept it yet, and the answer shows the order as it is.
    expect(await move(order.id, { to: 'accepted' })).toMatchObject({
      status: 409,
      body: { code: 'PAYMENT_REQUIRED', order: { status: 'new' } },
    });
    await payments.transact(
      { organizationId: ORG, provider: 'payme', environment: 'sandbox', nowMs: clock.nowMs() },
      async (tx) => {
        const created = await tx.insert({
          providerTransactionId: 'payme-tx-1',
          orderId: order.id,
          amountTiyin: 9_200_000n,
          providerTimeMs: clock.nowMs(),
        });
        if (!created) throw new Error('payment was not created');
        await tx.markPerformed(created.id);
      },
    );
    expect((await link()).body).toMatchObject({ status: 'paid', paid: true, url: null });
    expect((await move(order.id, { to: 'accepted' })).status).toBe(200);

    // The setting moves the gate: here an order may be accepted and is held at the door.
    await settings.set({
      key: 'delivery.orders.online_payment_before',
      scope,
      value: 'on_the_way',
      actor,
    });
    const later = await place({ paymentMethod: 'payme' });
    expect((await move(later.id, { to: 'accepted' })).status).toBe(200);
    await move(later.id, { to: 'preparing', prepMinutes: 10 });
    await move(later.id, { to: 'ready' });
    expect((await move(later.id, { to: 'on_the_way' })).body.code).toBe('PAYMENT_REQUIRED');
    expect(flowErrors).toEqual([]);
  });
});
