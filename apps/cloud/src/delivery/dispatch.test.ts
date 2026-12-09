import {
  CloudDeliveryStore,
  CloudDispatchStore,
  CloudSettingsStore,
  type CourierCandidateRow,
  type OfferRow,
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
import { buildDispatchPlan, pickCouriers, stepDispatch } from './dispatch-plan.js';
import { DispatchService } from './dispatch-service.js';
import { DISPATCH_SETTINGS, type DispatchRules, type DispatchStage } from './dispatch-settings.js';
import { DeliveryOrderService } from './order-service.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const rules: DispatchRules = {
  stages: DISPATCH_SETTINGS.stages.defaultValue,
  pilotBelowOnline: 10,
  pilotWindowSec: 60,
  pilotRounds: 2,
  locationMaxAgeSec: 120,
  transportLimits: DISPATCH_SETTINGS.transportLimits.defaultValue,
};
const ORG = '01940000-0000-7000-8000-00000000aaaa';
const pickup = { lat: 40.1, lon: 67.84 };
// One thousandth of a degree of latitude is about 111 m; by the road factor about 144 m.
const courier = (id: string, over: Partial<CourierCandidateRow> = {}): CourierCandidateRow => ({
  accountId: id,
  employerOrganizationId: null,
  transport: 'car',
  lat: 40.1,
  lon: 67.84,
  idleSinceMs: 0n,
  activeOrders: 0,
  ...over,
});
const order = { organizationId: ORG, pickup, weightG: 2000, distanceM: 1400 };
const platform = (over: Partial<DispatchStage> = {}): DispatchStage => ({
  audience: 'platform',
  radiusM: 1500,
  maxCouriers: 3,
  mode: 'sequential',
  windowSec: 25,
  ...over,
});
const pick = (stage: DispatchStage, couriers: CourierCandidateRow[], refused: string[] = []) =>
  pickCouriers(stage, order, couriers, rules, 1300, new Set(refused));

describe('@mezon/cloud - courier search plan', () => {
  it('uses the full ladder with enough drivers and a flat one in pilot mode', () => {
    expect(buildDispatchPlan(rules, 10)).toEqual(rules.stages);
    expect(buildDispatchPlan(rules, 9)).toEqual([
      rules.stages[0],
      { audience: 'platform', radiusM: 8000, maxCouriers: null, mode: 'broadcast', windowSec: 60 },
      { audience: 'platform', radiusM: 8000, maxCouriers: null, mode: 'broadcast', windowSec: 60 },
    ]);
    expect(buildDispatchPlan({ ...rules, pilotBelowOnline: 0 }, 0)).toEqual(rules.stages);
  });

  it('offers to the nearest first, and to the longest idle on a tie', () => {
    const picked = pick(platform(), [
      courier('far', { lat: 40.109 }),
      courier('near', { lat: 40.101 }),
      courier('tie-new', { lat: 40.105, idleSinceMs: 900n }),
      courier('tie-old', { lat: 40.105, idleSinceMs: 100n }),
      courier('outside', { lat: 40.12 }),
    ]);
    // Only the nearest three of the four inside 1.5 km.
    expect(picked).toEqual(['near', 'tie-old', 'tie-new']);
  });

  it('keeps own couriers and platform drivers apart', () => {
    const all = [
      courier('driver'),
      courier('ours', { employerOrganizationId: ORG }),
      courier('theirs', { employerOrganizationId: '01940000-0000-7000-8000-00000000bbbb' }),
    ];
    expect(pick(rules.stages[0], all)).toEqual(['ours']);
    expect(pick(platform(), all)).toEqual(['driver']);
  });

  it('leaves out a courier who refused, is full, or whose transport cannot take the order', () => {
    const all = [
      courier('refused'),
      courier('full', { activeOrders: 2 }),
      // A walker takes at most 1 km of delivery; this order is 1.4 km.
      courier('walker', { transport: 'foot' }),
      courier('bike', { transport: 'bike', activeOrders: 1 }),
    ];
    expect(pick(platform(), all, ['refused'])).toEqual(['bike']);
    expect(
      pickCouriers(platform(), { ...order, weightG: 16_000 }, all, rules, 1300, new Set()),
    ).toEqual(['refused']);
  });

  it('walks the ladder: one by one, then everybody, then the dispatcher', () => {
    const plan = [platform({ maxCouriers: 2 }), platform({ mode: 'broadcast', radiusM: 3000 })];
    const near = ['a', 'b'];
    const wide = ['a', 'b', 'c'];
    const candidates = (stage: DispatchStage, refused: ReadonlySet<string>) =>
      (stage.mode === 'sequential' ? near : wide).filter((id) => !refused.has(id));
    let state = { stageIndex: 0, stageQueueJson: null as string | null, stageCursor: 0 };
    const offers: OfferRow[] = [];
    let now = 1_000_000n;
    const look = () => {
      const d = stepDispatch(state, offers, plan, candidates, unixMsFromBigInt(now));
      for (const o of offers)
        if (d.expireOfferIds.includes(o.id)) Object.assign(o, { status: 'expired' });
      for (const s of d.sendOffers) {
        offers.push({
          id: `o${String(offers.length)}`,
          orderId: 'order',
          courierAccountId: s.courierAccountId,
          stageIndex: s.stageIndex,
          status: 'sent',
          sentAtMs: now,
          expiresAtMs: BigInt(s.expiresAtMs),
        });
      }
      state = d;
      return { state: d.state, sent: d.sendOffers.map((s) => s.courierAccountId) };
    };

    expect(look()).toEqual({ state: 'searching', sent: ['a'] });
    // Looking again while the offer is open changes nothing.
    now += 10_000n;
    expect(look()).toEqual({ state: 'searching', sent: [] });
    // "a" lets it run out: "b" is next.
    now += 15_000n;
    expect(look()).toEqual({ state: 'searching', sent: ['b'] });
    // "b" refuses: the stage is empty, so the wider circle is asked at once, without "b".
    Object.assign(offers[1], { status: 'declined' });
    expect(look()).toEqual({ state: 'searching', sent: ['a', 'c'] });
    expect(state.stageIndex).toBe(1);
    now += 25_000n;
    expect(look()).toEqual({ state: 'exhausted', sent: [] });
    expect(offers.map((o) => o.status)).toEqual(['expired', 'declined', 'expired', 'expired']);
  });

  it('gives up at once when nobody is online', () => {
    const d = stepDispatch(
      { stageIndex: 0, stageQueueJson: null, stageCursor: 0 },
      [],
      rules.stages,
      () => [],
      unixMsFromBigInt(1n),
    );
    expect(d).toMatchObject({ state: 'exhausted', sendOffers: [] });
  });
});

// Each step is several round trips to PostgreSQL; a loaded CI machine needs the room.
describePg('@mezon/cloud - courier search in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  let dispatch: DispatchService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const OWN = '01940000-0000-7000-8000-0000000000e0';
  const D1 = '01940000-0000-7000-8000-0000000000d1';
  const D2 = '01940000-0000-7000-8000-0000000000d2';
  const D3 = '01940000-0000-7000-8000-0000000000d3';
  const actor = { id: 'test', name: 'Test' };
  const merchant = { kind: 'merchant', id: 'm1' } as const;
  const place = () =>
    orders.place({
      organizationId: ORG as UuidV7,
      storeId: STORE,
      source: 'customer',
      actor: { kind: 'customer', id: 'u1' },
      customerPhone: '+998901234567',
      pickup,
      drop: { lat: 40.11, lon: 67.84 },
      goodsTotalTiyin: 5_000_000n,
    });
  const online = (accountId: string, lat: number, employerOrganizationId: string | null = null) =>
    dispatch.setPresence({
      accountId,
      employerOrganizationId,
      status: 'online',
      transport: 'car',
      at: { lat, lon: 67.84 },
    });
  const sentTo = async (orderId: string) =>
    (await dispatch.offers(orderId))
      .filter((o) => o.status === 'sent')
      .map((o) => o.courierAccountId);

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-dispatch-app-password-123456';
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
    dispatch = new DispatchService({
      store: new CloudDispatchStore(appConn.pool, () => idGen.nextId()),
      orders: orderStore,
      settings,
      clock,
    });
    orders = new DeliveryOrderService({
      store: orderStore,
      settings,
      clock,
      onMoved: (o) => dispatch.orderMoved(o),
    });
    const org = { kind: 'organization', id: ORG } as const;
    await settings.set({ key: MODULE_SETTINGS.delivery.key, scope: org, value: true, actor });
    // The full ladder, whatever the number of drivers online.
    await settings.set({
      key: DISPATCH_SETTINGS.pilotBelowOnline.key,
      scope: { kind: 'platform', id: null },
      value: 0,
      actor,
    });
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('asks the own courier first, then the nearest driver, and frees the courier at the end', async () => {
    await online(OWN, 40.1, ORG);
    await online(D1, 40.101);
    await online(D2, 40.105);
    const placed = await place();
    await orders.move({
      organizationId: ORG as UuidV7,
      orderId: placed.id,
      to: 'accepted',
      actor: merchant,
    });
    await dispatch.start(placed);
    await dispatch.start(placed);
    expect(await sentTo(placed.id)).toEqual([OWN]);

    // The own courier refuses: the nearest platform driver is asked without waiting.
    await dispatch.decline(OWN, placed.id);
    expect(await sentTo(placed.id)).toEqual([D1]);
    // Its 25 seconds run out: the next nearest.
    now += 26_000n;
    expect(await dispatch.tick()).toBe(1);
    expect(await sentTo(placed.id)).toEqual([D2]);
    // An offer that ran out can no longer be taken.
    expect(await dispatch.accept(D1, placed.id)).toEqual({ ok: false, code: 'OFFER_NOT_OPEN' });

    expect(await dispatch.accept(D2, placed.id)).toEqual({
      ok: true,
      courierKind: 'platform',
      repeated: false,
    });
    // Pressing again is not an error.
    expect(await dispatch.accept(D2, placed.id)).toMatchObject({ ok: true, repeated: true });
    expect(await orders.get(ORG as UuidV7, placed.id)).toMatchObject({
      courierAccountId: D2,
      courierKind: 'platform',
      status: 'accepted',
    });
    expect((await orders.history(ORG as UuidV7, placed.id)).at(-1)).toMatchObject({
      fromStatus: 'accepted',
      toStatus: 'accepted',
      actorKind: 'courier',
      actorId: D2,
      reason: 'courier_assigned',
    });
    expect((await dispatch.get(placed.id))?.state).toBe('assigned');

    // The driver carries the order to the end; then the search is closed and the driver is free.
    const driver = { kind: 'courier', id: D2 } as const;
    const move = (
      to: 'preparing' | 'ready' | 'on_the_way' | 'delivered',
      by = merchant as typeof merchant | typeof driver,
    ) =>
      orders.move({
        organizationId: ORG as UuidV7,
        orderId: placed.id,
        to,
        actor: by,
        prepMinutes: 10,
      });
    await move('preparing');
    await move('ready');
    await move('on_the_way', driver);
    await move('delivered', driver);
    expect((await dispatch.get(placed.id))?.state).toBe('finished');
  });

  it('gives the order to exactly one of two drivers who press together', async () => {
    await dispatch.setPresence({ accountId: OWN, status: 'offline', transport: 'car' });
    await online(D1, 40.101);
    await online(D2, 40.101);
    await online(D3, 40.101);
    // Straight to "everybody in 3 km at once".
    await settings.set({
      key: DISPATCH_SETTINGS.stages.key,
      scope: { kind: 'organization', id: ORG },
      value: [
        {
          audience: 'platform',
          radiusM: 3000,
          maxCouriers: null,
          mode: 'broadcast',
          windowSec: 30,
        },
      ],
      actor,
    });
    const placed = await place();
    await dispatch.start(placed);
    expect((await sentTo(placed.id)).sort()).toEqual([D1, D2, D3]);

    const results = await Promise.all([
      dispatch.accept(D1, placed.id),
      dispatch.accept(D2, placed.id),
      dispatch.accept(D3, placed.id),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([
      { ok: false, code: 'ORDER_TAKEN' },
      { ok: false, code: 'ORDER_TAKEN' },
    ]);
    const winner = [D1, D2, D3][results.findIndex((r) => r.ok)];
    expect((await orders.get(ORG as UuidV7, placed.id))?.courierAccountId).toBe(winner);
    expect((await dispatch.offers(placed.id)).map((o) => o.status).sort()).toEqual([
      'accepted',
      'superseded',
      'superseded',
    ]);
    // Exactly one line about the assignment in the journal.
    const assigned = (await orders.history(ORG as UuidV7, placed.id)).filter(
      (h) => h.reason === 'courier_assigned',
    );
    expect(assigned).toHaveLength(1);
  });

  it('hands the order to the dispatcher when nobody takes it, and stops when it is cancelled', async () => {
    const lost = await place();
    await dispatch.start(lost);
    now += 31_000n;
    await dispatch.tick();
    expect((await dispatch.get(lost.id))?.state).toBe('exhausted');
    expect(await dispatch.openOffers(D1)).toEqual([]);

    const cancelled = await place();
    await dispatch.start(cancelled);
    expect((await dispatch.openOffers(D1)).map((o) => o.orderId)).toEqual([cancelled.id]);
    await orders.move({
      organizationId: ORG as UuidV7,
      orderId: cancelled.id,
      to: 'cancelled',
      actor: merchant,
      cancelReason: 'out_of_stock',
    });
    expect((await dispatch.get(cancelled.id))?.state).toBe('cancelled');
    expect(await dispatch.openOffers(D1)).toEqual([]);
    expect(await dispatch.accept(D1, cancelled.id)).toEqual({ ok: false, code: 'ORDER_TAKEN' });
  });

  it('does not offer to a driver whose point is stale or who is resting', async () => {
    await dispatch.setPresence({ accountId: D2, status: 'resting', transport: 'car' });
    // D3 was last seen more than two minutes ago.
    now += 121_000n;
    await online(D1, 40.101);
    const placed = await place();
    await dispatch.start(placed);
    expect(await sentTo(placed.id)).toEqual([D1]);
  });

  it('puts offline a courier who leaves three offers in a row unanswered', async () => {
    for (const accountId of [OWN, D1, D2, D3]) {
      await dispatch.setPresence({ accountId, status: 'offline', transport: 'car' });
    }
    const SILENT = '01940000-0000-7000-8000-0000000000d9';
    const accepted = async () => {
      const placed = await place();
      await orders.move({
        organizationId: ORG as UuidV7,
        orderId: placed.id,
        to: 'accepted',
        actor: merchant,
      });
      await dispatch.start(placed);
      return placed;
    };
    const cancel = (orderId: string) =>
      orders.move({
        organizationId: ORG as UuidV7,
        orderId,
        to: 'cancelled',
        actor: merchant,
        cancelReason: 'out_of_stock',
      });
    // Three orders in a row: each offer waits out its window and runs out unanswered.
    for (let missed = 1; missed <= 3; missed += 1) {
      await online(SILENT, 40.101);
      const order = await accepted();
      // Still asked while fewer than three were missed.
      expect(await sentTo(order.id)).toEqual([SILENT]);
      now += 61_000n;
      await dispatch.tick();
      await cancel(order.id);
    }
    // The third one ran out too: the driver is not at the phone, and is asked no more.
    const second = await accepted();
    expect(await sentTo(second.id)).toEqual([]);
    await cancel(second.id);

    // Coming back online starts a clean count.
    await online(SILENT, 40.101);
    expect(await dispatch.putUnresponsiveOffline()).toEqual([]);
    const third = await accepted();
    expect(await sentTo(third.id)).toEqual([SILENT]);
    // A refusal is the driver's right and an answer: it never counts as silence.
    await dispatch.decline(SILENT, third.id);
    expect(await dispatch.putUnresponsiveOffline()).toEqual([]);

    // The number is a setting; zero switches the rule off.
    await settings.set({
      key: 'delivery.discipline.missed_offers_offline',
      scope: { kind: 'platform', id: null },
      value: 0,
      actor,
    });
    expect(await dispatch.putUnresponsiveOffline()).toEqual([]);
  });
});
