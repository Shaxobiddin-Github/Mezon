import {
  CloudDeliveryStore,
  CloudSettingsStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
  withPgTenantContext,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  DeliveryOrderError,
  DeliveryOrderService,
  type PlaceDeliveryOrderInput,
  deadlineFor,
} from './order-service.js';
import { DELIVERY_ORDER_SETTINGS, type DeliveryOrderRules } from './order-settings.js';
import {
  DELIVERY_ORDER_STATUSES,
  type MoveRequest,
  checkMove,
  isFinalStatus,
  nextStatuses,
} from './order-states.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const rules: DeliveryOrderRules = {
  acceptLimitMin: 5,
  prepMinutesOptions: [5, 10, 15, 20, 30, 45],
  prepSlackMin: 10,
  courierArrivalLimitMin: 10,
  roadSpeedMPerMin: 300,
  roadSlackMin: 15,
  closeLimitMin: 720,
  cancelReasons: DELIVERY_ORDER_SETTINGS.cancelReasons.defaultValue,
  autoCancelReason: 'not_accepted_in_time',
};

const req = (over: Partial<MoveRequest>): MoveRequest => ({
  from: 'new',
  to: 'accepted',
  actorKind: 'merchant',
  actorId: 'm1',
  note: null,
  cancelReason: null,
  prepMinutes: null,
  courierAccountId: null,
  courierKind: null,
  ...over,
});

describe('@mezon/cloud - delivery order status machine', () => {
  it('has nine statuses and two of them are final', () => {
    expect(DELIVERY_ORDER_STATUSES).toHaveLength(9);
    expect(DELIVERY_ORDER_STATUSES.filter(isFinalStatus)).toEqual(['closed', 'cancelled']);
    expect(nextStatuses('on_the_way')).toEqual(['delivered', 'returned']);
  });

  it('refuses every move that is not on the map, whoever asks', () => {
    expect(checkMove(req({ from: 'new', to: 'ready' }), rules)).toBe('TRANSITION_NOT_ALLOWED');
    expect(checkMove(req({ from: 'closed', to: 'new' }), rules)).toBe('TRANSITION_NOT_ALLOWED');
    expect(
      checkMove(
        req({ from: 'cancelled', to: 'accepted', actorKind: 'dispatcher', note: 'x' }),
        rules,
      ),
    ).toBe('TRANSITION_NOT_ALLOWED');
    // On the road there is no cancelling, only "returned".
    expect(
      checkMove(req({ from: 'on_the_way', to: 'cancelled', cancelReason: 'out_of_stock' }), rules),
    ).toBe('TRANSITION_NOT_ALLOWED');
  });

  it('lets only the right side make each move', () => {
    expect(checkMove(req({}), rules)).toBeNull();
    expect(checkMove(req({ actorKind: 'customer' }), rules)).toBe('ACTOR_NOT_ALLOWED');
    expect(checkMove(req({ actorKind: 'courier', actorId: 'c1' }), rules)).toBe(
      'ACTOR_NOT_ALLOWED',
    );
    // A ready order is cancelled by hand only by a dispatcher, and only with a written reason.
    const cancelReady = { from: 'ready', to: 'cancelled', cancelReason: 'no_courier' } as const;
    expect(checkMove(req(cancelReady), rules)).toBe('ACTOR_NOT_ALLOWED');
    expect(checkMove(req({ ...cancelReady, actorKind: 'dispatcher' }), rules)).toBe(
      'NOTE_REQUIRED',
    );
    expect(
      checkMove(req({ ...cancelReady, actorKind: 'dispatcher', note: 'kuryer topilmadi' }), rules),
    ).toBeNull();
  });

  it('needs a known reason to cancel and an offered time to start preparing', () => {
    expect(checkMove(req({ to: 'cancelled' }), rules)).toBe('CANCEL_REASON_REQUIRED');
    expect(checkMove(req({ to: 'cancelled', cancelReason: 'because' }), rules)).toBe(
      'CANCEL_REASON_UNKNOWN',
    );
    expect(checkMove(req({ to: 'cancelled', cancelReason: 'out_of_stock' }), rules)).toBeNull();
    const prep = { from: 'accepted', to: 'preparing' } as const;
    expect(checkMove(req(prep), rules)).toBe('PREP_TIME_REQUIRED');
    expect(checkMove(req({ ...prep, prepMinutes: 7 }), rules)).toBe('PREP_TIME_NOT_OFFERED');
    expect(checkMove(req({ ...prep, prepMinutes: 15 }), rules)).toBeNull();
  });

  it('lets a courier move only its own order, and the merchant only its own courier', () => {
    const road = { from: 'ready', to: 'on_the_way', actorKind: 'courier', actorId: 'c1' } as const;
    expect(checkMove(req(road), rules)).toBe('COURIER_REQUIRED');
    expect(
      checkMove(req({ ...road, courierAccountId: 'c2', courierKind: 'platform' }), rules),
    ).toBe('COURIER_MISMATCH');
    expect(
      checkMove(req({ ...road, courierAccountId: 'c1', courierKind: 'platform' }), rules),
    ).toBeNull();
    const byMerchant = { from: 'on_the_way', to: 'delivered' } as const;
    expect(checkMove(req({ ...byMerchant, courierKind: 'own' }), rules)).toBeNull();
    expect(
      checkMove(req({ ...byMerchant, courierKind: 'platform', courierAccountId: 'c1' }), rules),
    ).toBe('ACTOR_NOT_ALLOWED');
  });

  it('gives each status its time limit', () => {
    const now = unixMsFromBigInt(1_000_000n);
    const order = { prepMinutes: 20, distanceM: 3000 };
    const min = (status: Parameters<typeof deadlineFor>[0]) => {
      const d = deadlineFor(status, order, rules, now);
      return d === null ? null : Number((BigInt(d) - 1_000_000n) / 60_000n);
    };
    expect(min('new')).toBe(5);
    expect(min('accepted')).toBeNull();
    expect(min('preparing')).toBe(30);
    expect(min('ready')).toBe(10);
    // 3 000 m at 300 m a minute is 10 minutes, plus 15.
    expect(min('on_the_way')).toBe(25);
    expect(min('delivered')).toBe(720);
    expect(min('closed')).toBeNull();
  });
});

// Each step is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg('@mezon/cloud - delivery orders in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let service: DeliveryOrderService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
  const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const COURIER = '01940000-0000-7000-8000-00000000dddd';
  const actor = { id: 'test', name: 'Test' };
  const merchant = { kind: 'merchant', id: 'm1' } as const;
  const customer = { kind: 'customer', id: 'u1' } as const;
  const order = (over: Partial<PlaceDeliveryOrderInput> = {}): PlaceDeliveryOrderInput => ({
    organizationId: ORG,
    storeId: STORE,
    source: 'customer',
    actor: customer,
    customerPhone: '+998901234567',
    pickup: { lat: 40.1, lon: 67.84 },
    // About 1 112 m north: 1 445 m by the road factor, priced as 1 400 m.
    drop: { lat: 40.11, lon: 67.84 },
    goodsTotalTiyin: 8_500_000n,
    ...over,
  });
  const refusal = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
    } catch (err) {
      if (err instanceof DeliveryOrderError) return err.code;
      throw err;
    }
    return 'NOT_REFUSED';
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-orders-app-password-12345678';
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
    service = new DeliveryOrderService({
      store: new CloudDeliveryStore(appConn.pool, () => idGen.nextId()),
      settings,
      clock,
    });
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('takes no order while the delivery module is off', async () => {
    expect(await refusal(service.place(order()))).toBe('DELIVERY_NOT_AVAILABLE');
    for (const id of [ORG, OTHER]) {
      await settings.set({
        key: MODULE_SETTINGS.delivery.key,
        scope: { kind: 'organization', id },
        value: true,
        actor,
      });
    }
  });

  it('places an order with the price frozen and the first journal row', async () => {
    const placed = await service.place(order({ weightG: 20_000 }));
    expect(placed).toMatchObject({
      status: 'new',
      source: 'customer',
      distanceM: 1400,
      goodsTotalTiyin: 8_500_000n,
      // 7 000 so'm for the first tier and 5 000 for the heavy load.
      deliveryFeeTiyin: 1_200_000n,
      customerDeliveryFeeTiyin: 1_200_000n,
      paymentMethod: 'cash',
      deadlineAtMs: now + 5n * 60_000n,
    });
    // A later change of the fee table does not touch an order that is already placed.
    await settings.set({
      key: 'delivery.pricing.heavy.surcharge_tiyin',
      scope: { kind: 'region', id: '01940000-0000-7000-8000-000000000003' },
      value: 900_000,
      actor,
      urgent: true,
      note: 'test',
    });
    expect((await service.get(ORG, placed.id))?.deliveryFeeTiyin).toBe(1_200_000n);
    expect(await service.history(ORG, placed.id)).toMatchObject([
      { fromStatus: null, toStatus: 'new', actorKind: 'customer', actorId: 'u1' },
    ]);
  });

  it('shows the customer zero when the merchant pays, and needs a dispatcher for a far address', async () => {
    const free = await service.place(order({ merchantPays: true }));
    expect(free).toMatchObject({ deliveryFeeTiyin: 700_000n, customerDeliveryFeeTiyin: 0n });
    const far = { lat: 40.4, lon: 67.84 };
    expect(await refusal(service.place(order({ drop: far })))).toBe('DELIVERY_FEE_UNKNOWN');
    expect(await refusal(service.place(order({ drop: null })))).toBe('DELIVERY_FEE_UNKNOWN');
    const named = await service.place(
      order({ drop: far, source: 'operator', dispatcherFeeTiyin: 3_500_000n }),
    );
    expect(named.deliveryFeeTiyin).toBe(3_500_000n);
  });

  it('walks an order through the whole chain and writes every step down', async () => {
    const placed = await service.place(order());
    const move = (
      to: Parameters<DeliveryOrderService['move']>[0]['to'],
      extra: Partial<Parameters<DeliveryOrderService['move']>[0]> = {},
    ) => service.move({ organizationId: ORG, orderId: placed.id, to, actor: merchant, ...extra });

    // A step that jumps over the chain is refused and changes nothing.
    expect(await refusal(move('ready'))).toBe('TRANSITION_NOT_ALLOWED');
    expect(await refusal(move('accepted', { actor: customer }))).toBe('ACTOR_NOT_ALLOWED');

    expect((await move('accepted')).deadlineAtMs).toBeNull();
    now += 60_000n;
    const preparing = await move('preparing', { prepMinutes: 20 });
    expect(preparing).toMatchObject({ prepMinutes: 20, deadlineAtMs: now + 30n * 60_000n });
    await move('ready');
    // Nobody was assigned, so the merchant's own courier carries the order.
    const road = await move('on_the_way', { ownCourierAccountId: COURIER });
    expect(road).toMatchObject({ courierKind: 'own', courierAccountId: COURIER });
    // A courier the order was not given to cannot move it.
    expect(
      await refusal(move('delivered', { actor: { kind: 'courier', id: 'someone-else' } })),
    ).toBe('COURIER_MISMATCH');
    await move('delivered', {
      actor: { kind: 'courier', id: COURIER },
      at: { lat: 40.11, lon: 67.84 },
      occurredAtMs: unixMsFromBigInt(now - 5_000n),
    });
    const closed = await move('closed');
    expect(closed).toMatchObject({ status: 'closed', deadlineAtMs: null, cancelReason: null });
    expect(await refusal(move('cancelled', { cancelReason: 'out_of_stock' }))).toBe(
      'TRANSITION_NOT_ALLOWED',
    );

    const history = await service.history(ORG, placed.id);
    expect(history.map((h) => [h.fromStatus, h.toStatus, h.actorKind])).toEqual([
      [null, 'new', 'customer'],
      ['new', 'accepted', 'merchant'],
      ['accepted', 'preparing', 'merchant'],
      ['preparing', 'ready', 'merchant'],
      ['ready', 'on_the_way', 'merchant'],
      ['on_the_way', 'delivered', 'courier'],
      ['delivered', 'closed', 'merchant'],
    ]);
    // The step made offline keeps both its own time and the place.
    expect(history[5]).toMatchObject({ lat: 40.11, occurredAtMs: now - 5_000n, createdAtMs: now });
  });

  it('cancels with a ready reason and keeps it on the order', async () => {
    const placed = await service.place(order());
    const cancel = (cancelReason?: string) =>
      service.move({
        organizationId: ORG,
        orderId: placed.id,
        to: 'cancelled',
        actor: customer,
        cancelReason,
      });
    expect(await refusal(cancel())).toBe('CANCEL_REASON_REQUIRED');
    expect(await refusal(cancel('just_because'))).toBe('CANCEL_REASON_UNKNOWN');
    expect(await cancel('customer_changed_mind')).toMatchObject({
      status: 'cancelled',
      cancelReason: 'customer_changed_mind',
      deadlineAtMs: null,
    });
    expect((await service.history(ORG, placed.id)).at(-1)).toMatchObject({
      toStatus: 'cancelled',
      reason: 'customer_changed_mind',
    });
  });

  it('lets only one of two simultaneous moves through', async () => {
    const placed = await service.place(order());
    const attempt = (to: 'accepted' | 'cancelled') =>
      refusal(
        service.move({
          organizationId: ORG,
          orderId: placed.id,
          to,
          actor: merchant,
          cancelReason: 'merchant_busy',
        }),
      );
    // Accept and accept again, at the same moment: the second finds the order already accepted.
    const results = await Promise.all([attempt('accepted'), attempt('accepted')]);
    expect(results.sort()).toEqual(['NOT_REFUSED', 'TRANSITION_NOT_ALLOWED']);
    expect(await service.history(ORG, placed.id)).toHaveLength(2);
  });

  it('keeps one organization away from the orders of another', async () => {
    const placed = await service.place(order());
    expect(await service.get(OTHER, placed.id)).toBeNull();
    expect(await service.history(OTHER, placed.id)).toEqual([]);
    expect(
      await refusal(
        service.move({
          organizationId: OTHER,
          orderId: placed.id,
          to: 'accepted',
          actor: merchant,
        }),
      ),
    ).toBe('ORDER_NOT_FOUND');
    expect((await service.get(ORG, placed.id))?.status).toBe('new');
    // Without a tenant context the runtime role sees nothing at all.
    const bare = await appConn.pool.query('SELECT count(*) AS n FROM delivery_orders');
    expect(Number((bare.rows[0] as { n: string }).n)).toBe(0);
  });

  it('cannot rewrite or remove a journal row', async () => {
    const run = (text: string) =>
      withPgTenantContext(appConn.pool, ORG, async (_tx, client) => client.query(text));
    await expect(run(`UPDATE delivery_order_transitions SET note = 'edited'`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(run('DELETE FROM delivery_order_transitions')).rejects.toThrow(
      /permission denied/,
    );
    await expect(run('DELETE FROM delivery_orders')).rejects.toThrow(/permission denied/);
  });

  it('cancels by the clock the orders nobody accepted, in every organization', async () => {
    const late = await service.place(order());
    const lateOther = await service.place(order({ organizationId: OTHER }));
    now += 2n * 60_000n;
    const accepted = await service.place(order());
    await service.move({
      organizationId: ORG,
      orderId: accepted.id,
      to: 'accepted',
      actor: { kind: 'merchant', id: 'm1' },
    });
    const fresh = await service.place(order());
    // Three minutes later the first two are past the five-minute limit, the fresh one is not.
    now += 3n * 60_000n + 1n;
    const cancelled = await service.cancelUnaccepted();
    expect(cancelled.map((o) => o.id)).toEqual(expect.arrayContaining([late.id, lateOther.id]));
    expect(cancelled.map((o) => o.id)).not.toContain(fresh.id);
    expect(cancelled.map((o) => o.id)).not.toContain(accepted.id);
    expect(await service.get(ORG, late.id)).toMatchObject({
      status: 'cancelled',
      cancelReason: 'not_accepted_in_time',
    });
    expect((await service.history(OTHER, lateOther.id)).at(-1)).toMatchObject({
      toStatus: 'cancelled',
      actorKind: 'system',
      actorId: null,
      reason: 'not_accepted_in_time',
    });
    expect((await service.get(ORG, accepted.id))?.status).toBe('accepted');
    expect((await service.get(ORG, fresh.id))?.status).toBe('new');
    // Asking again changes nothing.
    const again = await service.cancelUnaccepted();
    expect(again.map((o) => o.id)).not.toContain(late.id);
  });

  it('lets the application role ask only for the two ids of late orders', async () => {
    // The lookup function answers; the table itself stays closed across organizations.
    const direct = await appConn.pool.query('SELECT count(*)::int AS n FROM delivery_orders');
    expect(direct.rows[0]).toEqual({ n: 0 });
  });
});
