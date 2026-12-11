import {
  CloudDeliveryStore,
  CloudRatingStore,
  CloudSettingsStore,
  type DeliveryOrderRow,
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
import { DeliveryOrderService } from '../delivery/order-service.js';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  type RateRequest,
  RatingError,
  RatingService,
  checkRate,
  summarize,
} from './rating-service.js';
import { RATING_SETTINGS, type RatingRules } from './rating-settings.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;
const DAY = 86_400_000n;

const rules: RatingRules = {
  enabled: true,
  windowDays: 7,
  commentsEnabled: true,
  commentMaxLength: 500,
  merchantMinCount: 5,
  courierMinCount: 5,
  appealWindowDays: 7,
};

const req = (over: Partial<RateRequest> = {}): RateRequest => ({
  target: 'merchant',
  stars: 5,
  comment: null,
  authorAccountId: 'u1',
  order: { status: 'delivered', customerAccountId: 'u1', courierAccountId: 'c1' },
  deliveredAtMs: 1_000n,
  nowMs: 2_000n,
  ...over,
});

describe('@mezon/cloud - rating rules', () => {
  it('is switched off by default, like every new feature', () => {
    expect(RATING_SETTINGS.enabled.defaultValue).toBe(false);
    expect(checkRate(req(), { ...rules, enabled: false })).toBe('RATINGS_NOT_AVAILABLE');
    expect(checkRate(req(), rules)).toBeNull();
  });

  it('takes a rating only for an order the customer received', () => {
    const order = (status: DeliveryOrderRow['status']) => ({
      status,
      customerAccountId: 'u1',
      courierAccountId: 'c1',
    });
    expect(checkRate(req({ order: order('closed') }), rules)).toBeNull();
    for (const status of ['new', 'on_the_way', 'returned', 'cancelled'] as const) {
      expect(checkRate(req({ order: order(status) }), rules)).toBe('ORDER_NOT_DELIVERED');
    }
    expect(checkRate(req({ deliveredAtMs: null }), rules)).toBe('ORDER_NOT_DELIVERED');
  });

  it('takes it only from the customer of the order, inside the window', () => {
    expect(checkRate(req({ authorAccountId: 'u2' }), rules)).toBe('NOT_ORDER_CUSTOMER');
    expect(checkRate(req({ authorAccountId: null }), rules)).toBe('NOT_ORDER_CUSTOMER');
    // A phone order has no customer account: an operator enters the rating.
    const phoneOrder = { status: 'delivered', customerAccountId: null, courierAccountId: null };
    expect(checkRate(req({ authorAccountId: null, order: phoneOrder } as never), rules)).toBeNull();
    expect(checkRate(req({ nowMs: 1_000n + 7n * DAY }), rules)).toBeNull();
    expect(checkRate(req({ nowMs: 1_001n + 7n * DAY }), rules)).toBe('RATING_WINDOW_CLOSED');
    expect(checkRate(req({ nowMs: 1_001n + 7n * DAY }), { ...rules, windowDays: 8 })).toBeNull();
  });

  it('checks the stars, the comment and that there is a courier to rate', () => {
    expect(checkRate(req({ stars: 0 }), rules)).toBe('STARS_OUT_OF_RANGE');
    expect(checkRate(req({ stars: 6 }), rules)).toBe('STARS_OUT_OF_RANGE');
    expect(checkRate(req({ stars: 4.5 }), rules)).toBe('STARS_OUT_OF_RANGE');
    expect(checkRate(req({ comment: 'x'.repeat(501) }), rules)).toBe('COMMENT_TOO_LONG');
    expect(checkRate(req({ comment: 'yaxshi' }), { ...rules, commentsEnabled: false })).toBe(
      'COMMENTS_NOT_AVAILABLE',
    );
    const noCourier = { status: 'delivered', customerAccountId: 'u1', courierAccountId: null };
    expect(checkRate(req({ target: 'courier', order: noCourier } as never), rules)).toBe(
      'NO_COURIER_TO_RATE',
    );
  });

  it('shows an average only after the minimum number of ratings', () => {
    expect(summarize('merchant', 'm', { ratingCount: 4, starsSum: 20 }, rules).average).toBeNull();
    expect(summarize('merchant', 'm', { ratingCount: 6, starsSum: 26 }, rules)).toMatchObject({
      ratingCount: 6,
      average: 4.3,
      minCount: 5,
    });
    expect(
      summarize('courier', 'c', { ratingCount: 2, starsSum: 9 }, { ...rules, courierMinCount: 2 })
        .average,
    ).toBe(4.5);
    expect(
      summarize('courier', 'c', { ratingCount: 0, starsSum: 0 }, { ...rules, courierMinCount: 1 })
        .average,
    ).toBeNull();
  });
});

describePg('@mezon/cloud - ratings in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let orders: DeliveryOrderService;
  let ratings: RatingService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa' as UuidV7;
  const OTHER = '01940000-0000-7000-8000-00000000bbbb' as UuidV7;
  const STORE = '01940000-0000-7000-8000-00000000cccc' as UuidV7;
  const COURIER = '01940000-0000-7000-8000-00000000dddd';
  const CUSTOMER = '01940000-0000-7000-8000-00000000eeee';
  const actor = { id: 'test', name: 'Test' };
  const merchant = { kind: 'merchant', id: 'm1' } as const;

  const refusal = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
    } catch (err) {
      if (err instanceof RatingError) return err.code;
      throw err;
    }
    return 'NOT_REFUSED';
  };

  /** Places an order and walks it to `delivered` with the merchant's own courier. */
  const deliveredOrder = async (organizationId: UuidV7 = ORG): Promise<DeliveryOrderRow> => {
    const placed = await orders.place({
      organizationId,
      storeId: STORE,
      source: 'customer',
      actor: { kind: 'customer', id: CUSTOMER },
      customerAccountId: CUSTOMER,
      customerPhone: '+998901234567',
      pickup: { lat: 40.1, lon: 67.84 },
      drop: { lat: 40.11, lon: 67.84 },
      goodsTotalTiyin: 8_500_000n,
    });
    const move = (
      to: Parameters<DeliveryOrderService['move']>[0]['to'],
      extra: Partial<Parameters<DeliveryOrderService['move']>[0]> = {},
    ) => orders.move({ organizationId, orderId: placed.id, to, actor: merchant, ...extra });
    await move('accepted');
    await move('preparing', { prepMinutes: 20 });
    await move('ready');
    await move('on_the_way', { ownCourierAccountId: COURIER });
    return move('delivered');
  };
  const rate = (
    order: DeliveryOrderRow,
    over: Partial<Parameters<RatingService['rate']>[0]> = {},
  ) =>
    ratings.rate({
      organizationId: order.organizationId as UuidV7,
      orderId: order.id,
      target: 'merchant',
      stars: 5,
      authorAccountId: CUSTOMER,
      ...over,
    });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-ratings-app-password-12345678';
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
    ratings = new RatingService({
      store: new CloudRatingStore(appConn.pool, () => idGen.nextId()),
      orders: orderStore,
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
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('takes no rating until ratings are switched on for the merchant', async () => {
    const order = await deliveredOrder();
    expect(await refusal(rate(order))).toBe('RATINGS_NOT_AVAILABLE');
    for (const id of [ORG, OTHER]) {
      await settings.set({
        key: RATING_SETTINGS.enabled.key,
        scope: { kind: 'organization', id },
        value: true,
        actor,
      });
    }
    expect(await refusal(rate({ ...order, id: STORE }))).toBe('ORDER_NOT_FOUND');
  });

  it('takes one rating for the merchant and one for the courier of a delivered order', async () => {
    const order = await deliveredOrder();
    const forMerchant = await rate(order, { stars: 4, comment: '  Tez yetkazildi  ' });
    expect(forMerchant).toMatchObject({
      target: 'merchant',
      targetId: ORG,
      stars: 4,
      comment: 'Tez yetkazildi',
      authorAccountId: CUSTOMER,
      hiddenAtMs: null,
      appealStatus: null,
    });
    const forCourier = await rate(order, { target: 'courier', stars: 5 });
    expect(forCourier).toMatchObject({ target: 'courier', targetId: COURIER, comment: null });
    // A second try changes nothing, even when two arrive together.
    expect(await refusal(rate(order, { stars: 1 }))).toBe('ALREADY_RATED');
    const twice = await Promise.allSettled([
      rate(order, { target: 'courier', stars: 1 }),
      rate(order, { target: 'courier', stars: 1 }),
    ]);
    expect(twice.every((r) => r.status === 'rejected')).toBe(true);
    expect(await ratings.forOrder(ORG, order.id)).toHaveLength(2);
    expect(await refusal(rate(order, { authorAccountId: COURIER }))).toBe('NOT_ORDER_CUSTOMER');
  });

  it('refuses an order that is not delivered, and one whose window has passed', async () => {
    const placed = await orders.place({
      organizationId: ORG,
      storeId: STORE,
      source: 'customer',
      actor: { kind: 'customer', id: CUSTOMER },
      customerAccountId: CUSTOMER,
      customerPhone: '+998901234567',
      pickup: { lat: 40.1, lon: 67.84 },
      drop: { lat: 40.11, lon: 67.84 },
      goodsTotalTiyin: 1_000_000n,
    });
    expect(await refusal(rate(placed))).toBe('ORDER_NOT_DELIVERED');

    const order = await deliveredOrder();
    const start = now;
    now = start + 7n * DAY + 1n;
    expect(await refusal(rate(order))).toBe('RATING_WINDOW_CLOSED');
    // The window is a setting: a longer one opens the same order again.
    await settings.set({
      key: RATING_SETTINGS.windowDays.key,
      scope: { kind: 'organization', id: ORG },
      value: 10,
      actor,
    });
    expect((await rate(order, { stars: 2 })).stars).toBe(2);
    now = start;
  });

  it('keeps the average of a merchant and of a courier, shown after the minimum count', async () => {
    // So far the merchant has 4 and 2, the courier one 5.
    expect(await ratings.summary('merchant', ORG)).toMatchObject({
      ratingCount: 2,
      average: null,
      minCount: 5,
    });
    await settings.set({
      key: RATING_SETTINGS.merchantMinCount.key,
      scope: { kind: 'platform', id: null },
      value: 3,
      actor,
    });
    await rate(await deliveredOrder(), { stars: 5 });
    expect(await ratings.summary('merchant', ORG)).toMatchObject({ ratingCount: 3, average: 3.7 });

    // A courier's figure gathers the ratings from every merchant the courier worked for.
    await rate(await deliveredOrder(OTHER), { target: 'courier', stars: 3 });
    await settings.set({
      key: RATING_SETTINGS.courierMinCount.key,
      scope: { kind: 'platform', id: null },
      value: 2,
      actor,
    });
    expect(await ratings.summary('courier', COURIER)).toMatchObject({
      ratingCount: 2,
      average: 4,
    });
    expect(await ratings.summary('merchant', OTHER)).toMatchObject({ ratingCount: 0 });
  });

  it('hides a rating with a reason, takes it out of the average, and shows it again', async () => {
    const order = await deliveredOrder();
    const rating = await rate(order, { stars: 1, comment: 'haqorat' });
    expect(await ratings.summary('merchant', ORG)).toMatchObject({ ratingCount: 4, average: 3 });
    const hide = { organizationId: ORG, ratingId: rating.id, by: 'platform_admin:1' };
    expect(await refusal(ratings.setHidden({ ...hide, hidden: true }))).toBe('REASON_REQUIRED');
    const hidden = await ratings.setHidden({ ...hide, hidden: true, reason: 'haqoratli matn' });
    expect(hidden).toMatchObject({
      hiddenAtMs: now,
      hiddenBy: 'platform_admin:1',
      hiddenReason: 'haqoratli matn',
    });
    expect(await refusal(ratings.setHidden({ ...hide, hidden: true, reason: 'x' }))).toBe(
      'ALREADY_HIDDEN',
    );
    expect(await ratings.summary('merchant', ORG)).toMatchObject({ ratingCount: 3, average: 3.7 });
    expect((await ratings.list({ organizationId: ORG })).map((r) => r.id)).not.toContain(rating.id);
    expect(
      (await ratings.list({ organizationId: ORG, includeHidden: true })).map((r) => r.id),
    ).toContain(rating.id);

    const shown = await ratings.setHidden({ ...hide, hidden: false });
    expect(shown).toMatchObject({ hiddenAtMs: null, hiddenBy: null, hiddenReason: null });
    expect(await refusal(ratings.setHidden({ ...hide, hidden: false }))).toBe('NOT_HIDDEN');
    expect(await ratings.summary('merchant', ORG)).toMatchObject({ ratingCount: 4, average: 3 });
  });

  it('lets the rated side appeal once; an upheld appeal hides the rating', async () => {
    const [worst] = (await ratings.list({ organizationId: ORG })).filter((r) => r.stars === 1);
    if (!worst) throw new Error('expected the one-star rating');
    const ref = { organizationId: ORG, ratingId: worst.id };
    expect(await refusal(ratings.appeal({ ...ref, by: 'merchant:m1', note: '  ' }))).toBe(
      'NOTE_REQUIRED',
    );
    expect(await refusal(ratings.resolveAppeal({ ...ref, upheld: true, by: 'a' }))).toBe(
      'NO_OPEN_APPEAL',
    );
    const open = await ratings.appeal({ ...ref, by: 'merchant:m1', note: 'Buyurtma boshqa' });
    expect(open).toMatchObject({
      appealStatus: 'open',
      appealBy: 'merchant:m1',
      appealNote: 'Buyurtma boshqa',
      appealAtMs: now,
      hiddenAtMs: null,
    });
    expect(await refusal(ratings.appeal({ ...ref, by: 'merchant:m1', note: 'yana' }))).toBe(
      'ALREADY_APPEALED',
    );
    const upheld = await ratings.resolveAppeal({ ...ref, upheld: true, by: 'platform_admin:1' });
    expect(upheld).toMatchObject({
      appealStatus: 'upheld',
      appealResolvedBy: 'platform_admin:1',
      appealResolvedAtMs: now,
      hiddenBy: 'platform_admin:1',
      hiddenReason: 'appeal_upheld',
      // What the merchant wrote stays on the row.
      appealBy: 'merchant:m1',
      appealNote: 'Buyurtma boshqa',
    });
    expect(await ratings.summary('merchant', ORG)).toMatchObject({ ratingCount: 3, average: 3.7 });

    // A rejected appeal leaves the rating where it was; a late appeal is not taken.
    const [two] = (await ratings.list({ organizationId: ORG })).filter((r) => r.stars === 2);
    if (!two) throw new Error('expected the two-star rating');
    await ratings.appeal({ organizationId: ORG, ratingId: two.id, by: 'merchant:m1', note: 'x' });
    const rejected = await ratings.resolveAppeal({
      organizationId: ORG,
      ratingId: two.id,
      upheld: false,
      by: 'platform_admin:1',
    });
    expect(rejected).toMatchObject({ appealStatus: 'rejected', hiddenAtMs: null });
    const [five] = (await ratings.list({ organizationId: ORG })).filter((r) => r.stars === 5);
    if (!five) throw new Error('expected a five-star rating');
    const start = now;
    now = start + 7n * DAY + 1n;
    expect(
      await refusal(
        ratings.appeal({ organizationId: ORG, ratingId: five.id, by: 'merchant:m1', note: 'x' }),
      ),
    ).toBe('APPEAL_WINDOW_CLOSED');
    now = start;
  });

  it('keeps one merchant away from the ratings of another, and nothing is ever deleted', async () => {
    const [mine] = await ratings.list({ organizationId: ORG });
    if (!mine) throw new Error('expected a rating');
    expect(
      await refusal(
        ratings.setHidden({
          organizationId: OTHER,
          ratingId: mine.id,
          hidden: true,
          by: 'a',
          reason: 'x',
        }),
      ),
    ).toBe('RATING_NOT_FOUND');
    expect(
      (await ratings.list({ organizationId: OTHER })).every((r) => r.target === 'courier'),
    ).toBe(true);
    const bare = await appConn.pool.query('SELECT count(*) AS n FROM delivery_ratings');
    expect(Number((bare.rows[0] as { n: string }).n)).toBe(0);
    const run = (text: string) =>
      withPgTenantContext(appConn.pool, ORG, async (_tx, client) => client.query(text));
    await expect(run('DELETE FROM delivery_ratings')).rejects.toThrow(/permission denied/);
    await expect(run('DELETE FROM rating_aggregates')).rejects.toThrow(/permission denied/);
  });
});
