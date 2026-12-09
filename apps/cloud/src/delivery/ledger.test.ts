import {
  CloudLedgerStore,
  CloudSettingsStore,
  type DeliveryOrderRow,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  LedgerError,
  type LedgerRules,
  LedgerService,
  businessDayOf,
  ledgerLinesFor,
} from './ledger.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const rules: LedgerRules = {
  courierFeeTiyin: 100_000,
  courierOperatorFeeTiyin: 200_000,
  merchantSmallFeeTiyin: 100_000,
  merchantLargeFeeTiyin: 200_000,
  merchantLargeFromTiyin: 3_000_000,
  merchantOwnCourierFeeTiyin: 100_000,
  riskFundShareBp: 2000,
  onlineCourierFeeSource: 'merchant_cash',
  dayOffsetMin: 300,
};
const ORG = '01940000-0000-7000-8000-00000000aaaa';
const DRIVER = '01940000-0000-7000-8000-0000000000d1';
const OWN = '01940000-0000-7000-8000-0000000000e0';
let orderNo = 0;
const order = (over: Partial<DeliveryOrderRow> = {}): DeliveryOrderRow =>
  ({
    id: `01940000-0000-7000-8000-${String(++orderNo).padStart(12, '0')}`,
    organizationId: ORG,
    regionId: null,
    source: 'customer',
    status: 'delivered',
    paymentMethod: 'cash',
    courierAccountId: DRIVER,
    courierKind: 'platform',
    // The example of specification 5.6: a meal of 85 000 so'm, delivery 10 000.
    goodsTotalTiyin: 8_500_000n,
    deliveryFeeTiyin: 1_000_000n,
    customerDeliveryFeeTiyin: 1_000_000n,
    ...over,
  }) as DeliveryOrderRow;
const sumOf = (lines: ReturnType<typeof ledgerLinesFor>, account: string, ownerId: string | null) =>
  lines
    .filter((l) => l.account === account && l.ownerId === ownerId)
    .reduce((s, l) => s + l.amountTiyin, 0n);
const total = (lines: ReturnType<typeof ledgerLinesFor>) =>
  lines.reduce((s, l) => s + l.amountTiyin, 0n);

describe('@mezon/cloud - delivery money lines', () => {
  it("reproduces the cash order of the specification, to the so'm", () => {
    const o = order();
    const pickedUp = ledgerLinesFor({ ...o, status: 'on_the_way' }, rules);
    const delivered = ledgerLinesFor(o, rules);
    const all = [...pickedUp, ...delivered];
    expect(total(pickedUp)).toBe(0n);
    expect(total(delivered)).toBe(0n);
    expect(sumOf(all, 'customer', null)).toBe(-9_500_000n);
    // The driver: -85 000 to the restaurant, +95 000 from the customer, -1 000 platform fee.
    expect(sumOf(all, 'courier_cash', DRIVER) + sumOf(all, 'courier_balance', DRIVER)).toBe(
      900_000n,
    );
    // The restaurant: +85 000, and 2 000 owed to the platform.
    expect(sumOf(all, 'merchant_cash', ORG) + sumOf(all, 'merchant_account', ORG)).toBe(8_300_000n);
    // 3 000 of fees: a fifth of each goes to the risk fund.
    expect(sumOf(all, 'platform_income', null)).toBe(240_000n);
    expect(sumOf(all, 'risk_fund', null)).toBe(60_000n);
  });

  it('charges by the size of the order, the kind of courier and who entered the order', () => {
    const merchantFee = (o: DeliveryOrderRow) =>
      -sumOf(ledgerLinesFor(o, rules), 'merchant_account', ORG);
    const courierFee = (o: DeliveryOrderRow) =>
      -sumOf(ledgerLinesFor(o, rules), 'courier_balance', o.courierAccountId);
    expect(merchantFee(order({ goodsTotalTiyin: 2_999_900n }))).toBe(100_000n);
    expect(merchantFee(order({ goodsTotalTiyin: 3_000_000n }))).toBe(200_000n);
    expect(courierFee(order({ source: 'operator' }))).toBe(200_000n);
    const own = order({ courierKind: 'own', courierAccountId: OWN });
    expect(merchantFee(own)).toBe(100_000n);
    expect(courierFee(own)).toBe(0n);
  });

  it('lets the merchant pay for the delivery without touching what the driver earns', () => {
    const free = order({ customerDeliveryFeeTiyin: 0n });
    const all = [
      ...ledgerLinesFor({ ...free, status: 'on_the_way' }, rules),
      ...ledgerLinesFor(free, rules),
    ];
    expect(total(all)).toBe(0n);
    expect(sumOf(all, 'customer', null)).toBe(-8_500_000n);
    expect(sumOf(all, 'courier_cash', DRIVER)).toBe(1_000_000n);
    expect(sumOf(all, 'merchant_cash', ORG)).toBe(7_500_000n);
  });

  it('charges nothing before delivery and nothing for an order that was not delivered', () => {
    for (const status of [
      'new',
      'accepted',
      'preparing',
      'ready',
      'cancelled',
      'returned',
    ] as const) {
      expect(ledgerLinesFor(order({ status }), rules)).toEqual([]);
    }
    // An own courier buys nothing: the goods are the shop's own.
    expect(ledgerLinesFor(order({ status: 'on_the_way', courierKind: 'own' }), rules)).toEqual([]);
    // An order nobody carries yet has no money lines, however it is paid.
    expect(ledgerLinesFor(order({ paymentMethod: 'payme', courierKind: null }), rules)).toEqual([]);
  });

  it('counts the day by local time', () => {
    // 19:30 UTC is already the next day in Tashkent.
    const at = unixMsFromBigInt(BigInt(Date.UTC(2026, 11, 3, 19, 30)));
    expect(businessDayOf(at, 300)).toBe('2026-12-04');
    expect(businessDayOf(at, 0)).toBe('2026-12-03');
  });

  it('keeps the customer money out of the courier pocket when the order is paid online', () => {
    const o = order({ paymentMethod: 'payme' });
    const pickedUp = ledgerLinesFor({ ...o, status: 'on_the_way' }, rules);
    const delivered = ledgerLinesFor(o, rules);
    const all = [...pickedUp, ...delivered];
    expect(total(pickedUp)).toBe(0n);
    expect(total(delivered)).toBe(0n);
    // The customer paid 95 000 to the merchant's own Payme; the courier never held it.
    expect(sumOf(all, 'customer', null)).toBe(-9_500_000n);
    expect(sumOf(all, 'bank', ORG)).toBe(9_500_000n);
    // The driver got the whole delivery fee from the merchant and owes the platform fee.
    expect(sumOf(all, 'courier_cash', DRIVER)).toBe(1_000_000n);
    expect(sumOf(all, 'merchant_cash', ORG)).toBe(-1_000_000n);
    expect(sumOf(all, 'courier_balance', DRIVER)).toBe(-100_000n);
    expect(sumOf(all, 'merchant_account', ORG)).toBe(-200_000n);
    expect(sumOf(all, 'platform_income', null) + sumOf(all, 'risk_fund', null)).toBe(300_000n);

    // The other setting: nothing at the counter, the fee reaches the driver's balance on
    // delivery and the merchant owes it to the platform together with its own fee.
    const byPayout = { ...rules, onlineCourierFeeSource: 'payout' } as const;
    expect(ledgerLinesFor({ ...o, status: 'on_the_way' }, byPayout)).toEqual([]);
    const paidOut = ledgerLinesFor(o, byPayout);
    expect(total(paidOut)).toBe(0n);
    expect(sumOf(paidOut, 'courier_cash', DRIVER)).toBe(0n);
    expect(sumOf(paidOut, 'merchant_cash', ORG)).toBe(0n);
    expect(sumOf(paidOut, 'courier_balance', DRIVER)).toBe(900_000n);
    expect(sumOf(paidOut, 'merchant_account', ORG)).toBe(-1_200_000n);
    expect(sumOf(paidOut, 'bank', ORG)).toBe(9_500_000n);
    // The setting does not touch a cash order.
    expect(ledgerLinesFor(order(), byPayout)).toEqual(ledgerLinesFor(order(), rules));

    // The merchant's own courier: no cash moves at all, only the merchant's platform fee.
    const own = order({ paymentMethod: 'click', courierKind: 'own', courierAccountId: OWN });
    expect(ledgerLinesFor({ ...own, status: 'on_the_way' }, rules)).toEqual([]);
    expect(ledgerLinesFor({ ...own, status: 'closed' }, rules)).toEqual([]);
    const ownDelivered = ledgerLinesFor(own, rules);
    expect(total(ownDelivered)).toBe(0n);
    expect(sumOf(ownDelivered, 'courier_cash', OWN)).toBe(0n);
    expect(sumOf(ownDelivered, 'merchant_account', ORG)).toBe(-100_000n);
  });
});

describePg('@mezon/cloud - delivery ledger in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let store: CloudLedgerStore;
  let ledger: LedgerService;
  const idGen = new DeterministicUuidV7Generator();
  const now = BigInt(Date.UTC(2026, 11, 3, 9, 0));
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const DAY = '2026-12-03';

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-ledger-app-password-12345678';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    store = new CloudLedgerStore(appConn.pool, () => idGen.nextId());
    ledger = new LedgerService({
      store,
      settings: new SettingsService({
        store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
        registry: createSettingsRegistry(),
        clock,
        secretBox: null,
        cacheTtlMs: 0,
      }),
      clock,
    });
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it("closes a platform driver's day with a difference of zero", async () => {
    const first = order();
    const second = order({
      goodsTotalTiyin: 2_000_000n,
      deliveryFeeTiyin: 700_000n,
      customerDeliveryFeeTiyin: 700_000n,
    });
    for (const o of [first, second]) {
      expect(await ledger.orderMoved({ ...o, status: 'on_the_way' })).toBe(true);
      expect(await ledger.orderMoved(o)).toBe(true);
    }
    const report = await ledger.closeCourierDay(DRIVER, DAY, 'dispatcher-1');
    expect(report).toMatchObject({
      collectedTiyin: 12_200_000n,
      paidToMerchantsTiyin: 10_500_000n,
      handedOverTiyin: 0n,
      // Two delivery fees are the driver's own.
      earnedTiyin: 1_700_000n,
      inHandTiyin: 1_700_000n,
      platformFeesTiyin: 200_000n,
      differenceTiyin: 0n,
      closed: { keptTiyin: 1_700_000n, closedBy: 'dispatcher-1' },
    });
    // Closing again keeps the first record.
    expect((await ledger.closeCourierDay(DRIVER, DAY, 'someone-else')).closed?.closedBy).toBe(
      'dispatcher-1',
    );
  });

  it('never counts an order twice', async () => {
    const o = order();
    const results = await Promise.all([
      ledger.orderMoved(o),
      ledger.orderMoved(o),
      ledger.orderMoved(o),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await ledger.orderMoved(o)).toBe(false);
    const res = await appConn.pool.query(
      'SELECT count(*) AS n FROM ledger_entries WHERE order_id = $1',
      [o.id],
    );
    expect(Number((res.rows[0] as { n: string }).n)).toBe(9);
  });

  it("does not close an own courier's day until the money is brought to the shop", async () => {
    const o = order({ courierKind: 'own', courierAccountId: OWN });
    await ledger.orderMoved({ ...o, status: 'on_the_way' });
    await ledger.orderMoved(o);
    const open = await ledger.courierDay(OWN, DAY);
    expect(open).toMatchObject({
      inHandTiyin: 9_500_000n,
      earnedTiyin: 0n,
      differenceTiyin: 9_500_000n,
    });
    await expect(ledger.closeCourierDay(OWN, DAY, 'kassir')).rejects.toBeInstanceOf(LedgerError);

    await ledger.orderMoved({ ...o, status: 'closed' });
    const closed = await ledger.closeCourierDay(OWN, DAY, 'kassir');
    expect(closed).toMatchObject({
      collectedTiyin: 9_500_000n,
      handedOverTiyin: 9_500_000n,
      inHandTiyin: 0n,
      differenceTiyin: 0n,
      closed: { keptTiyin: 0n },
    });
    expect(await store.balance('merchant_cash', ORG, DAY)).toBeGreaterThanOrEqual(9_500_000n);
  });

  it('keeps the books balanced and unchangeable', async () => {
    expect(await store.totalOfAllLines()).toBe(0n);
    await expect(
      store.post(
        {
          postingKey: 'broken',
          orderId: null,
          businessDay: DAY,
          occurredAtMs: clock.nowMs(),
          lines: [{ account: 'bank', ownerId: null, amountTiyin: 1n }],
        },
        clock.nowMs(),
      ),
    ).rejects.toThrow(/does not balance/);
    await expect(appConn.pool.query('UPDATE ledger_entries SET amount_tiyin = 1')).rejects.toThrow(
      /permission denied/,
    );
    await expect(appConn.pool.query('DELETE FROM ledger_entries')).rejects.toThrow(
      /permission denied/,
    );
    await expect(appConn.pool.query('DELETE FROM ledger_day_closings')).rejects.toThrow(
      /permission denied/,
    );
  });
});
