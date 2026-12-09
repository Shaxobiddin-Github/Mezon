import {
  CloudAntifraudStore,
  CloudDeliveryStore,
  CloudSettingsStore,
  type DeliveryOrderRow,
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
import { DeliveryOrderService, type PlaceDeliveryOrderInput } from '../delivery/order-service.js';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { AntifraudService } from './antifraud-service.js';
import { ANTIFRAUD_SETTINGS } from './antifraud-settings.js';
import {
  type FraudThresholds,
  type OrderFraudFacts,
  evaluateOrderFraud,
  isFraudCheckpoint,
} from './rules.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const thresholds: FraudThresholds = {
  doorRefusals: 2,
  cancellations: 3,
  ordersPerPhone: 5,
  newAccountMinDelivered: 1,
  newAccountCashLimitTiyin: 50_000_000n,
};
const facts = (over: Partial<OrderFraudFacts> = {}): OrderFraudFacts => ({
  status: 'new',
  paymentMethod: 'cash',
  payableTiyin: 10_000_000n,
  doorRefusals: 0,
  cancellations: 0,
  ordersPlaced: 1,
  deliveredBefore: 0,
  ...over,
});
const rulesOf = (f: OrderFraudFacts, t: FraudThresholds = thresholds) =>
  evaluateOrderFraud(f, t).map((x) => x.rule);

describe('@mezon/cloud - anti-fraud rules', () => {
  it('finds nothing in an ordinary order', () => {
    expect(rulesOf(facts())).toEqual([]);
    expect(rulesOf(facts({ doorRefusals: 1, cancellations: 2, ordersPlaced: 4 }))).toEqual([]);
  });

  it('looks at an order only when it is placed, refused or cancelled', () => {
    expect(isFraudCheckpoint('new')).toBe(true);
    expect(isFraudCheckpoint('returned')).toBe(true);
    expect(isFraudCheckpoint('cancelled')).toBe(true);
    expect(isFraudCheckpoint('accepted')).toBe(false);
    expect(isFraudCheckpoint('closed')).toBe(false);
  });

  it('flags refusals at the door when they happen and on the next order', () => {
    expect(rulesOf(facts({ status: 'returned', doorRefusals: 2 }))).toEqual(['door_refusals']);
    expect(rulesOf(facts({ doorRefusals: 3 }))).toEqual(['door_refusals']);
    // A cancellation says nothing new about refusals.
    expect(rulesOf(facts({ status: 'cancelled', doorRefusals: 3 }))).toEqual([]);
  });

  it('flags repeated cancellations and many orders from one phone', () => {
    expect(rulesOf(facts({ status: 'cancelled', cancellations: 3 }))).toEqual(['cancellations']);
    expect(evaluateOrderFraud(facts({ ordersPlaced: 6 }), thresholds)).toEqual([
      { rule: 'orders_per_phone', observed: 6n, threshold: 5n },
    ]);
    // Many orders are counted only when a new one is placed.
    expect(rulesOf(facts({ status: 'returned', ordersPlaced: 9 }))).toEqual([]);
  });

  it('flags a large cash order of a new customer only', () => {
    const big = { payableTiyin: 50_000_001n };
    expect(evaluateOrderFraud(facts(big), thresholds)).toEqual([
      { rule: 'new_account_cash_limit', observed: 50_000_001n, threshold: 50_000_000n },
    ]);
    expect(rulesOf(facts({ payableTiyin: 50_000_000n }))).toEqual([]);
    expect(rulesOf(facts({ ...big, paymentMethod: 'payme' }))).toEqual([]);
    expect(rulesOf(facts({ ...big, deliveredBefore: 1 }))).toEqual([]);
    expect(rulesOf(facts({ ...big, status: 'cancelled' }))).toEqual([]);
  });

  it('switches a rule off at threshold 0', () => {
    const off: FraudThresholds = {
      doorRefusals: 0,
      cancellations: 0,
      ordersPerPhone: 0,
      newAccountMinDelivered: 1,
      newAccountCashLimitTiyin: 0n,
    };
    expect(
      rulesOf(
        facts({ doorRefusals: 9, cancellations: 9, ordersPlaced: 9, payableTiyin: 10n ** 12n }),
        off,
      ),
    ).toEqual([]);
  });

  it('can trip several rules at once', () => {
    expect(
      rulesOf(
        facts({ doorRefusals: 2, cancellations: 3, ordersPlaced: 5, payableTiyin: 10n ** 9n }),
      ),
    ).toEqual(['door_refusals', 'cancellations', 'orders_per_phone', 'new_account_cash_limit']);
  });
});

// Each step is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg('@mezon/cloud - anti-fraud in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  let antifraud: AntifraudService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
  const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const actor = { id: 'test', name: 'Test' };
  const merchant = { kind: 'merchant', id: 'm1' } as const;
  const customer = { kind: 'customer', id: 'u1' } as const;
  const place = (over: Partial<PlaceDeliveryOrderInput> = {}): Promise<DeliveryOrderRow> => {
    now += 1_000n;
    return orders.place({
      organizationId: ORG,
      storeId: STORE,
      source: 'customer',
      actor: customer,
      customerPhone: '+998901110001',
      pickup: { lat: 40.1, lon: 67.84 },
      drop: { lat: 40.11, lon: 67.84 },
      goodsTotalTiyin: 8_500_000n,
      ...over,
    });
  };
  const set = (key: string, value: unknown, id: UuidV7 = ORG) =>
    settings.set({ key, scope: { kind: 'organization', id }, value, actor });
  const flagsOf = async (phone: string, org: UuidV7 = ORG) =>
    (await antifraud.list(org, { customerPhone: phone, limit: 50 }))
      .map((f) => `${f.rule}@${f.orderStatus}`)
      .sort();
  /** Takes an order to the customer's door, where it is refused. */
  const refuseAtDoor = async (id: string): Promise<void> => {
    const move = (to: 'accepted' | 'preparing' | 'ready' | 'on_the_way' | 'returned') =>
      orders.move({
        organizationId: ORG,
        orderId: id,
        to,
        actor: merchant,
        ...(to === 'preparing' ? { prepMinutes: 15 } : {}),
      });
    for (const to of ['accepted', 'preparing', 'ready', 'on_the_way', 'returned'] as const) {
      now += 1_000n;
      await move(to);
    }
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-antifraud-app-password-1234';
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
    antifraud = new AntifraudService({
      store: new CloudAntifraudStore(appConn.pool, () => idGen.nextId()),
      settings,
      clock,
    });
    orders = new DeliveryOrderService({
      store: new CloudDeliveryStore(appConn.pool, () => idGen.nextId()),
      settings,
      clock,
      onMoved: async (order) => {
        await antifraud.orderMoved(order);
      },
    });
    for (const id of [ORG, OTHER]) await set(MODULE_SETTINGS.delivery.key, true, id);
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('writes nothing while the check is switched off', async () => {
    const phone = '+998901110000';
    await place({ customerPhone: phone, goodsTotalTiyin: 90_000_000n });
    expect(await flagsOf(phone)).toEqual([]);
    await set(ANTIFRAUD_SETTINGS.enabled.key, true);
  });

  it('flags a large cash order of a new customer and leaves the order alone', async () => {
    const phone = '+998901110002';
    const big = await place({ customerPhone: phone, goodsTotalTiyin: 60_000_000n });
    expect(big.status).toBe('new');
    const [flag] = await antifraud.list(ORG, { orderId: big.id, limit: 10 });
    expect(flag).toMatchObject({
      rule: 'new_account_cash_limit',
      orderStatus: 'new',
      customerPhone: phone,
      observed: big.goodsTotalTiyin + big.customerDeliveryFeeTiyin,
      threshold: 50_000_000n,
    });
    // The order itself is untouched: a flag never blocks.
    expect((await orders.get(ORG, big.id))?.status).toBe('new');
    // Checking again adds nothing.
    expect(await antifraud.orderMoved(big)).toEqual([]);
    expect(await antifraud.list(ORG, { orderId: big.id, limit: 10 })).toHaveLength(1);

    const online = await place({
      customerPhone: '+998901110003',
      goodsTotalTiyin: 60_000_000n,
      paymentMethod: 'payme',
    });
    expect(await antifraud.list(ORG, { orderId: online.id, limit: 10 })).toEqual([]);
  });

  it('flags many orders from one phone, by the threshold in the settings', async () => {
    const phone = '+998901110004';
    await set(ANTIFRAUD_SETTINGS.ordersPerPhoneThreshold.key, 3);
    await place({ customerPhone: phone });
    await place({ customerPhone: phone });
    expect(await flagsOf(phone)).toEqual([]);
    const third = await place({ customerPhone: phone });
    expect(await antifraud.list(ORG, { orderId: third.id, limit: 10 })).toMatchObject([
      { rule: 'orders_per_phone', observed: 3n, threshold: 3n },
    ]);
    // Orders older than the window are not counted.
    now += 25n * 3_600_000n;
    await place({ customerPhone: phone });
    expect(await flagsOf(phone)).toEqual(['orders_per_phone@new']);
    // The rule stays on for this merchant; the tests below place several orders per phone.
    await set(ANTIFRAUD_SETTINGS.ordersPerPhoneThreshold.key, 0);
  });

  it("counts the customer's own cancellations, not the merchant's", async () => {
    const phone = '+998901110005';
    await set(ANTIFRAUD_SETTINGS.cancellationsThreshold.key, 2);
    const cancel = async (cancelReason: string, by: typeof merchant | typeof customer) => {
      const placed = await place({ customerPhone: phone });
      now += 1_000n;
      await orders.move({
        organizationId: ORG,
        orderId: placed.id,
        to: 'cancelled',
        actor: by,
        cancelReason,
      });
    };
    await cancel('out_of_stock', merchant);
    await cancel('out_of_stock', merchant);
    await cancel('customer_changed_mind', customer);
    expect(await flagsOf(phone)).toEqual([]);
    await cancel('customer_changed_mind', customer);
    expect(await flagsOf(phone)).toEqual(['cancellations@cancelled']);
    // The next order of this phone carries the warning from the start.
    await place({ customerPhone: phone });
    expect(await flagsOf(phone)).toEqual(['cancellations@cancelled', 'cancellations@new']);
  });

  it('flags the second refusal at the door and warns on the next order', async () => {
    const phone = '+998901110006';
    await refuseAtDoor((await place({ customerPhone: phone })).id);
    expect(await flagsOf(phone)).toEqual([]);
    await refuseAtDoor((await place({ customerPhone: phone })).id);
    expect(await flagsOf(phone)).toEqual(['door_refusals@returned']);
    await place({ customerPhone: phone });
    expect(await flagsOf(phone)).toEqual(['door_refusals@new', 'door_refusals@returned']);
  });

  it("keeps one merchant's flags away from another", async () => {
    expect((await antifraud.list(ORG, { limit: 200 })).length).toBeGreaterThan(0);
    expect(await antifraud.list(OTHER, { limit: 200 })).toEqual([]);
    // The same phone at another merchant starts with a clean history.
    await set(ANTIFRAUD_SETTINGS.enabled.key, true, OTHER);
    await place({ organizationId: OTHER, customerPhone: '+998901110006' });
    expect(await flagsOf('+998901110006', OTHER)).toEqual([]);
  });

  it('cannot change or remove a flag as the runtime role', async () => {
    const run = (sql: string) =>
      appConn.pool.query(sql).then(
        () => 'ok',
        (err: { code?: string }) => err.code,
      );
    expect(await run("UPDATE antifraud_flags SET rule = 'x1'")).toBe('42501');
    expect(await run('DELETE FROM antifraud_flags')).toBe('42501');
  });
});
