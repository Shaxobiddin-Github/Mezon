import {
  CloudDeliveryStore,
  CloudLedgerStore,
  CloudReturnStore,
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
import { DeliveryOrderService } from '../delivery/order-service.js';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  type ReturnAsk,
  ReturnError,
  ReturnService,
  checkReturnRequest,
  returnLinesFor,
} from './return-service.js';
import { RETURN_SETTINGS, type ReturnRules } from './return-settings.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
const DRIVER = '01940000-0000-7000-8000-0000000000d1';
const CUSTOMER = '01940000-0000-7000-8000-0000000000c1';
const MIN = 60_000n;

const rules: ReturnRules = {
  enabled: true,
  reasons: RETURN_SETTINGS.reasons.defaultValue,
  nonReturnableKinds: ['medicine'],
  dispatcherReviewRequired: true,
};
const DELIVERED_AT = 1_796_000_000_000n;
const order = (over: Partial<DeliveryOrderRow> = {}): DeliveryOrderRow =>
  ({
    id: '01940000-0000-7000-8000-000000000001',
    organizationId: ORG,
    kind: 'goods',
    status: 'delivered',
    paymentMethod: 'cash',
    customerAccountId: CUSTOMER,
    courierAccountId: DRIVER,
    courierKind: 'platform',
    goodsTotalTiyin: 8_500_000n,
    deliveryFeeTiyin: 1_000_000n,
    customerDeliveryFeeTiyin: 1_000_000n,
    ...over,
  }) as DeliveryOrderRow;
const ask = (over: Partial<ReturnAsk> = {}): ReturnAsk => ({
  kind: 'refund',
  reason: 'wrong_or_damaged_item',
  requesterKind: 'customer',
  requesterId: CUSTOMER,
  photoCount: 1,
  ...over,
});
const check = (
  o: DeliveryOrderRow,
  a: ReturnAsk,
  afterMin = 0,
  deliveredAt: bigint | null = DELIVERED_AT,
  r: ReturnRules = rules,
) => {
  const res = checkReturnRequest(
    o,
    deliveredAt,
    a,
    r,
    unixMsFromBigInt(DELIVERED_AT + BigInt(afterMin) * MIN),
  );
  return res.ok ? res.terms : res.code;
};

describe('@mezon/cloud - return rules', () => {
  it('follows the table of the specification for who pays and what comes back', () => {
    // The merchant's fault: goods money and the delivery fee, from the merchant.
    expect(check(order(), ask())).toMatchObject({
      goodsRefundTiyin: 8_500_000n,
      deliveryRefundTiyin: 1_000_000n,
      payer: 'merchant',
    });
    // Damaged on the road: the platform driver pays.
    expect(check(order(), ask({ reason: 'damaged_in_transit' }))).toMatchObject({
      payer: 'courier',
      deliveryRefundTiyin: 1_000_000n,
    });
    // The merchant's own courier is the merchant's staff.
    expect(
      check(order({ courierKind: 'own' }), ask({ reason: 'damaged_in_transit' })),
    ).toMatchObject({ payer: 'merchant' });
    // Goods of good quality the customer did not like: the delivery fee stays.
    expect(check(order(), ask({ reason: 'changed_mind', photoCount: 0 }))).toMatchObject({
      goodsRefundTiyin: 8_500_000n,
      deliveryRefundTiyin: 0n,
      payer: 'merchant',
    });
    // Free delivery: there is no fee to give back.
    expect(check(order({ customerDeliveryFeeTiyin: 0n }), ask())).toMatchObject({
      deliveryRefundTiyin: 0n,
    });
  });

  it('keeps to the time window of each reason', () => {
    expect(check(order(), ask(), 1440)).toMatchObject({ payer: 'merchant' });
    expect(check(order(), ask(), 1441)).toBe('RETURN_WINDOW_PASSED');
    expect(check(order(), ask({ reason: 'damaged_in_transit' }), 31)).toBe('RETURN_WINDOW_PASSED');
    const food = order({ kind: 'prepared_food' });
    expect(check(food, ask({ reason: 'poor_food_quality' }), 60)).toMatchObject({
      payer: 'merchant',
    });
    expect(check(food, ask({ reason: 'poor_food_quality' }), 61)).toBe('RETURN_WINDOW_PASSED');
    expect(check(order(), ask({ reason: 'changed_mind', photoCount: 0 }), 14_400)).toMatchObject({
      payer: 'merchant',
    });
  });

  it('refuses what the rules do not allow', () => {
    expect(check(order({ status: 'on_the_way' }), ask())).toBe('ORDER_NOT_DELIVERED');
    expect(check(order({ status: 'closed' }), ask(), 0, null)).toBe('ORDER_NOT_DELIVERED');
    expect(check(order({ status: 'closed' }), ask())).toMatchObject({ payer: 'merchant' });
    expect(check(order(), ask({ requesterId: 'someone-else' }))).toBe('NOT_YOUR_ORDER');
    expect(check(order(), ask({ reason: 'no_such_reason' }))).toBe('RETURN_REASON_UNKNOWN');
    expect(check(order(), ask({ reason: 'poor_food_quality' }))).toBe('RETURN_REASON_NOT_FOR_KIND');
    expect(check(order(), ask({ photoCount: 0 }))).toBe('PHOTO_REQUIRED');
    expect(check(order(), ask({ kind: 'exchange', reason: 'damaged_in_transit' }))).toBe(
      'EXCHANGE_NOT_OFFERED',
    );
    expect(check(order(), ask({ goodsRefundTiyin: 8_500_001n }))).toBe('REFUND_AMOUNT_INVALID');
    expect(check(order(), ask({ goodsRefundTiyin: 0n }))).toBe('REFUND_AMOUNT_INVALID');
    expect(check(order(), ask({ goodsRefundTiyin: 2_000_000n }))).toMatchObject({
      goodsRefundTiyin: 2_000_000n,
    });
  });

  it('returns a medicine only for a fault', () => {
    const medicine = order({ kind: 'medicine' });
    expect(check(medicine, ask({ reason: 'changed_mind', photoCount: 0 }))).toBe(
      'ORDER_KIND_NOT_RETURNABLE',
    );
    expect(check(medicine, ask())).toMatchObject({ payer: 'merchant' });
  });

  it('moves no money for an exchange', () => {
    expect(check(order(), ask({ kind: 'exchange' }))).toMatchObject({
      goodsRefundTiyin: 0n,
      deliveryRefundTiyin: 0n,
    });
  });

  it('writes balanced refund lines from whoever pays, for a cash order only', () => {
    const approved = {
      status: 'approved',
      goodsRefundTiyin: 8_500_000n,
      deliveryRefundTiyin: 1_000_000n,
    } as const;
    const byMerchant = returnLinesFor(order(), { ...approved, payer: 'merchant' });
    expect(byMerchant).toEqual([
      { account: 'merchant_cash', ownerId: ORG, amountTiyin: -9_500_000n, memo: 'return_refund' },
      { account: 'customer', ownerId: null, amountTiyin: 9_500_000n, memo: 'return_refund' },
    ]);
    expect(returnLinesFor(order(), { ...approved, payer: 'courier' })[0]).toMatchObject({
      account: 'courier_balance',
      ownerId: DRIVER,
      amountTiyin: -9_500_000n,
    });
    expect(returnLinesFor(order(), { ...approved, payer: 'risk_fund' })[0]).toMatchObject({
      account: 'risk_fund',
      ownerId: null,
    });
    expect(
      returnLinesFor(order(), { ...approved, payer: 'merchant', status: 'requested' }),
    ).toEqual([]);
    expect(
      returnLinesFor(order({ paymentMethod: 'payme' }), { ...approved, payer: 'merchant' }),
    ).toEqual([]);
  });
});

describePg('@mezon/cloud - returns in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  let ledger: CloudLedgerStore;
  let returns: ReturnService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const actor = { id: 'test', name: 'Test' };
  const merchant = { kind: 'merchant', id: 'm1' } as const;
  const customer = { kind: 'customer', id: CUSTOMER } as const;

  const refusal = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
    } catch (err) {
      if (err instanceof ReturnError) return err.code;
      throw err;
    }
    return 'NOT_REFUSED';
  };

  /** A delivered cash order of 85 000 so'm with a delivery fee the customer paid. */
  const delivered = async (organizationId: UuidV7 = ORG): Promise<DeliveryOrderRow> => {
    const placed = await orders.place({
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
    const move = (to: DeliveryOrderRow['status'], extra: object = {}) =>
      orders.move({ organizationId, orderId: placed.id, to, actor: merchant, ...extra });
    await move('accepted');
    await move('preparing', { prepMinutes: 10 });
    await move('ready');
    await move('on_the_way');
    return move('delivered');
  };
  const request = (o: DeliveryOrderRow, over: object = {}) =>
    returns.request({
      organizationId: o.organizationId as UuidV7,
      orderId: o.id,
      kind: 'refund',
      reason: 'wrong_or_damaged_item',
      actor: customer,
      photoRefs: ['returns/photo-1.jpg'],
      note: '  Boshqa tovar keldi  ',
      ...over,
    });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-returns-app-password-1234567';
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
    const orderStore = new CloudDeliveryStore(appConn.pool, () => idGen.nextId());
    orders = new DeliveryOrderService({ store: orderStore, settings, clock });
    ledger = new CloudLedgerStore(appConn.pool, () => idGen.nextId());
    returns = new ReturnService({
      store: new CloudReturnStore(appConn.pool, () => idGen.nextId()),
      orders: orderStore,
      ledger,
      settings,
      clock,
    });
    for (const id of [ORG, OTHER]) {
      await settings.set({
        key: MODULE_SETTINGS.delivery.key,
        scope: { kind: 'organization', id },
        value: true,
        actor,
      });
    }
  }, 180_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('takes no request until returns are switched on', async () => {
    const o = await delivered();
    expect(await returns.reasonsFor({ organizationId: ORG })).toEqual([]);
    expect(await refusal(request(o))).toBe('RETURNS_NOT_AVAILABLE');
    for (const id of [ORG, OTHER]) {
      await settings.set({
        key: RETURN_SETTINGS.enabled.key,
        scope: { kind: 'organization', id },
        value: true,
        actor,
      });
    }
    expect((await returns.reasonsFor({ organizationId: ORG })).map((r) => r.key)).toContain(
      'changed_mind',
    );
  });

  it('goes from the request through the merchant to the dispatcher, then refunds once', async () => {
    const o = await delivered();
    const before = await ledger.balance('merchant_cash', ORG);
    const opened = await request(o);
    expect(opened).toMatchObject({
      status: 'requested',
      kind: 'refund',
      payer: 'merchant',
      goodsRefundTiyin: 8_500_000n,
      deliveryRefundTiyin: o.customerDeliveryFeeTiyin,
      customerNote: 'Boshqa tovar keldi',
      photoRefs: ['returns/photo-1.jpg'],
    });
    expect(await refusal(request(o))).toBe('RETURN_ALREADY_OPEN');

    const agreed = await returns.merchantDecide({
      organizationId: ORG,
      returnId: opened.id,
      approve: true,
      by: 'm1',
    });
    expect(agreed).toMatchObject({ status: 'merchant_approved', merchantDecision: 'approved' });
    // Nothing is paid before the dispatcher has looked.
    expect(await ledger.balance('merchant_cash', ORG)).toBe(before);
    expect(
      await refusal(
        returns.merchantDecide({
          organizationId: ORG,
          returnId: opened.id,
          approve: false,
          by: 'm1',
          note: 'x',
        }),
      ),
    ).toBe('RETURN_ALREADY_ANSWERED');

    const final = await returns.dispatcherDecide({
      organizationId: ORG,
      returnId: opened.id,
      approve: true,
      by: 'dispatcher-1',
    });
    expect(final).toMatchObject({
      status: 'approved',
      decidedByKind: 'dispatcher',
      decidedBy: 'dispatcher-1',
      decidedAtMs: now,
    });
    const refund = 8_500_000n + o.customerDeliveryFeeTiyin;
    expect(await ledger.balance('merchant_cash', ORG)).toBe(before - refund);
    // Settling again adds nothing: the posting key is the request.
    expect(await returns.settleAgain(ORG, opened.id)).toBe(false);
    expect(await ledger.balance('merchant_cash', ORG)).toBe(before - refund);
    expect(await ledger.totalOfAllLines()).toBe(0n);
    expect(
      await refusal(
        returns.dispatcherDecide({
          organizationId: ORG,
          returnId: opened.id,
          approve: false,
          by: 'd',
          note: 'x',
        }),
      ),
    ).toBe('RETURN_ALREADY_DECIDED');
  });

  it('lets the dispatcher overrule the merchant and pay from the risk fund, with a reason', async () => {
    const o = await delivered();
    const opened = await request(o, { goodsRefundTiyin: 2_000_000n });
    expect(
      await refusal(
        returns.merchantDecide({
          organizationId: ORG,
          returnId: opened.id,
          approve: false,
          by: 'm1',
        }),
      ),
    ).toBe('NOTE_REQUIRED');
    const refused = await returns.merchantDecide({
      organizationId: ORG,
      returnId: opened.id,
      approve: false,
      by: 'm1',
      note: "Tovar to'g'ri berilgan",
    });
    expect(refused).toMatchObject({ status: 'merchant_rejected', decidedAtMs: null });
    expect((await returns.listOpen(ORG)).map((r) => r.id)).toContain(opened.id);

    const decide = (over: object) =>
      returns.dispatcherDecide({
        organizationId: ORG,
        returnId: opened.id,
        approve: true,
        by: 'dispatcher-1',
        ...over,
      });
    expect(await refusal(decide({ payer: 'risk_fund' }))).toBe('NOTE_REQUIRED');
    // The merchant's own courier carried it: there is no platform driver to charge.
    expect(await refusal(decide({ payer: 'courier', note: 'x' }))).toBe('COURIER_REQUIRED');
    expect(await refusal(decide({ goodsRefundTiyin: 9_000_000n, note: 'x' }))).toBe(
      'REFUND_AMOUNT_INVALID',
    );
    const fund = await ledger.balance('risk_fund', null);
    const merchantCash = await ledger.balance('merchant_cash', ORG);
    const final = await decide({ payer: 'risk_fund', note: 'Nizoli holat' });
    expect(final).toMatchObject({
      status: 'approved',
      payer: 'risk_fund',
      merchantDecision: 'rejected',
      decisionNote: 'Nizoli holat',
    });
    expect(await ledger.balance('risk_fund', null)).toBe(
      fund - 2_000_000n - o.customerDeliveryFeeTiyin,
    );
    expect(await ledger.balance('merchant_cash', ORG)).toBe(merchantCash);
    expect((await returns.listOpen(ORG)).map((r) => r.id)).not.toContain(opened.id);
  });

  it('pays nothing for a refused request and lets the customer ask again', async () => {
    const o = await delivered();
    const opened = await request(o);
    const total = await ledger.balance('customer', null);
    expect(
      await refusal(
        returns.dispatcherDecide({
          organizationId: ORG,
          returnId: opened.id,
          approve: false,
          by: 'd',
        }),
      ),
    ).toBe('NOTE_REQUIRED');
    const refused = await returns.dispatcherDecide({
      organizationId: ORG,
      returnId: opened.id,
      approve: false,
      by: 'dispatcher-1',
      note: "Rasmda nuqson ko'rinmaydi",
    });
    expect(refused).toMatchObject({ status: 'rejected', decidedByKind: 'dispatcher' });
    expect(await ledger.balance('customer', null)).toBe(total);
    expect(await request(o)).toMatchObject({ status: 'requested' });
    expect(await returns.listForOrder(ORG, o.id)).toHaveLength(2);
  });

  it('closes on the merchant’s word where the second look is switched off', async () => {
    await settings.set({
      key: RETURN_SETTINGS.dispatcherReviewRequired.key,
      scope: { kind: 'organization', id: ORG },
      value: false,
      actor,
    });
    const o = await delivered();
    const opened = await request(o, { kind: 'exchange' });
    const before = await ledger.balance('customer', null);
    const final = await returns.merchantDecide({
      organizationId: ORG,
      returnId: opened.id,
      approve: true,
      by: 'm1',
    });
    expect(final).toMatchObject({
      status: 'approved',
      kind: 'exchange',
      decidedByKind: 'merchant',
      goodsRefundTiyin: 0n,
    });
    // An exchange moves goods, not money.
    expect(await ledger.balance('customer', null)).toBe(before);
  });

  it('keeps to the window by the server time of the hand-over', async () => {
    const o = await delivered();
    now += 1441n * MIN;
    expect(await refusal(request(o))).toBe('RETURN_WINDOW_PASSED');
    expect(await request(o, { reason: 'changed_mind', photoRefs: [] })).toMatchObject({
      deliveryRefundTiyin: 0n,
    });
  });

  it('never shows or decides another organization’s request', async () => {
    const o = await delivered(OTHER);
    const opened = await request(o);
    expect(await returns.get(ORG, opened.id)).toBeNull();
    expect(
      await refusal(
        returns.dispatcherDecide({
          organizationId: ORG,
          returnId: opened.id,
          approve: true,
          by: 'd',
        }),
      ),
    ).toBe('RETURN_NOT_FOUND');
    expect(await refusal(request({ ...o, organizationId: ORG }))).toBe('ORDER_NOT_FOUND');
    await expect(appConn.pool.query('DELETE FROM delivery_returns')).rejects.toThrow(
      /permission denied/,
    );
  });
});
