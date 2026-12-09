import {
  CloudDeliveryStore,
  CloudDispatchStore,
  CloudLedgerStore,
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
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { DispatchService } from './dispatch-service.js';
import { NO_COURIER_SETTINGS } from './dispatch-settings.js';
import { LedgerService } from './ledger.js';
import { NoCourierService, noCourierCompensationLines, noCourierStage } from './no-courier.js';
import { createOrderFlow } from './order-flow.js';
import { DeliveryOrderService } from './order-service.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;
const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;

describe('@mezon/cloud - nobody takes the order: stages and compensation', () => {
  const rules = { dispatcherAlertSec: 120, customerChoiceSec: 360, autoCancelSec: 960 };
  const at = (sec: number) => noCourierStage(1_000_000n, 1_000_000n + BigInt(sec) * 1000n, rules);

  it('follows the timetable of the specification', () => {
    expect(at(0)).toBe('searching');
    expect(at(119)).toBe('searching');
    expect(at(120)).toBe('dispatcher');
    expect(at(359)).toBe('dispatcher');
    expect(at(360)).toBe('customer_choice');
    expect(at(959)).toBe('customer_choice');
    expect(at(960)).toBe('auto_cancel');
    // Zero switches the automatic cancellation off: the customer's choice stays open.
    expect(noCourierStage(0n, 10_000_000n, { ...rules, autoCancelSec: 0 })).toBe('customer_choice');
  });

  it('pays half of a prepared meal from the fund, and nothing otherwise', () => {
    const pay = { compensationBp: 5000, compensationKinds: ['food'] };
    const meal = { organizationId: ORG, kind: 'food', goodsTotalTiyin: 8_500_000n };
    const lines = noCourierCompensationLines(meal, true, pay);
    expect(lines).toMatchObject([
      { account: 'risk_fund', ownerId: null, amountTiyin: -4_250_000n },
      { account: 'merchant_account', ownerId: ORG, amountTiyin: 4_250_000n },
    ]);
    expect(lines.reduce((s, l) => s + l.amountTiyin, 0n)).toBe(0n);
    // Not prepared yet, or goods that go back on the shelf: nothing is lost.
    expect(noCourierCompensationLines(meal, false, pay)).toEqual([]);
    expect(noCourierCompensationLines({ ...meal, kind: 'goods' }, true, pay)).toEqual([]);
    expect(noCourierCompensationLines(meal, true, { ...pay, compensationBp: 0 })).toEqual([]);
  });
});

// Each step is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg('@mezon/cloud - nobody takes the order, in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  let dispatch: DispatchService;
  let ledgerStore: CloudLedgerStore;
  let noCourier: NoCourierService;
  const flowErrors: unknown[] = [];
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const actor = { id: 'test', name: 'Test' };
  const merchant = { kind: 'merchant', id: 'm1' } as const;
  const place = (kind: string) =>
    orders.place({
      organizationId: ORG,
      storeId: STORE,
      kind,
      source: 'customer',
      actor: { kind: 'customer', id: 'u1' },
      customerPhone: '+998901234567',
      pickup: { lat: 40.1, lon: 67.84 },
      drop: { lat: 40.11, lon: 67.84 },
      goodsTotalTiyin: 8_500_000n,
    });
  const move = (orderId: string, to: 'accepted' | 'preparing' | 'ready', prepMinutes?: number) =>
    orders.move({ organizationId: ORG, orderId, to, actor: merchant, prepMinutes });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-no-courier-app-password-12345';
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
      secretBox: null,
      cacheTtlMs: 0,
    });
    const deliveryStore = new CloudDeliveryStore(appConn.pool, nextId);
    const dispatchStore = new CloudDispatchStore(appConn.pool, nextId);
    dispatch = new DispatchService({
      store: dispatchStore,
      orders: deliveryStore,
      settings,
      clock,
    });
    ledgerStore = new CloudLedgerStore(appConn.pool, nextId);
    orders = new DeliveryOrderService({
      store: deliveryStore,
      settings,
      clock,
      onMoved: createOrderFlow({
        dispatch,
        settings,
        ledger: new LedgerService({ store: ledgerStore, settings, clock }),
        onError: (err) => flowErrors.push(err),
      }),
    });
    noCourier = new NoCourierService({
      dispatches: dispatchStore,
      orders,
      ledger: ledgerStore,
      settings,
      clock,
    });
    await settings.set({
      key: MODULE_SETTINGS.delivery.key,
      scope: { kind: 'organization', id: ORG },
      value: true,
      actor,
    });
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('cancels after the limit, pays for the prepared meal and leaves the rest alone', async () => {
    // Nobody is online, so every search runs out at once and waits for a person.
    const goods = await place('goods');
    await move(goods.id, 'accepted');
    const meal = await place('food');
    await move(meal.id, 'accepted');
    await move(meal.id, 'preparing', 15);
    await move(meal.id, 'ready');
    expect((await dispatch.get(meal.id))?.state).toBe('exhausted');

    now += 959n * 1000n;
    expect(await noCourier.cancelUnserved()).toEqual([]);
    // A search that began later is not due when the first two are.
    const late = await place('goods');
    await move(late.id, 'accepted');
    now += 1000n;
    const cancelled = await noCourier.cancelUnserved();
    expect(cancelled.map((o) => o.id).sort()).toEqual([goods.id, meal.id].sort());

    expect(await orders.get(ORG, meal.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'no_courier',
    });
    expect((await orders.history(ORG, meal.id)).at(-1)).toMatchObject({
      fromStatus: 'ready',
      toStatus: 'cancelled',
      actorKind: 'system',
      reason: 'no_courier',
    });
    expect((await dispatch.get(meal.id))?.state).toBe('cancelled');
    expect((await orders.get(ORG, late.id))?.status).toBe('accepted');

    // Half of the meal from the fund; nothing for the goods that were only accepted.
    expect(await ledgerStore.balance('risk_fund', null)).toBe(-4_250_000n);
    expect(await ledgerStore.balance('merchant_account', ORG)).toBe(4_250_000n);
    expect(await ledgerStore.totalOfAllLines()).toBe(0n);

    // Asking again cancels nothing and pays nothing twice.
    expect(await noCourier.cancelUnserved()).toEqual([]);
    expect(await ledgerStore.balance('risk_fund', null)).toBe(-4_250_000n);
    expect(flowErrors).toEqual([]);
  });

  it('never cancels by the clock where the setting switches it off', async () => {
    await settings.set({
      key: NO_COURIER_SETTINGS.autoCancelSec.key,
      scope: { kind: 'organization', id: ORG },
      value: 0,
      actor,
    });
    const order = await place('goods');
    await move(order.id, 'accepted');
    now += 3n * 3600n * 1000n;
    expect(await noCourier.cancelUnserved()).toEqual([]);
    expect((await orders.get(ORG, order.id))?.status).toBe('accepted');
  });
});
