import {
  CloudSettingsStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { MODULE_SETTINGS } from '../runtime/modules.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { registerDeliveryRoutes } from './delivery-routes.js';
import {
  DELIVERY_PRICING_SETTINGS,
  type DeliveryPricingRules,
  estimateRoadMeters,
  quoteDelivery,
  straightLineMeters,
} from './pricing.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

const rules: DeliveryPricingRules = {
  tiers: DELIVERY_PRICING_SETTINGS.tiers.defaultValue,
  roundDownM: 100,
  roadFactorPermille: 1300,
  heavyThresholdG: 15_000,
  heavySurchargeTiyin: 500_000,
  errandSurchargeTiyin: 500_000,
  operatorSurchargeTiyin: 100_000,
};

describe('@mezon/cloud - delivery price', () => {
  it('takes the tier of the distance rounded down to 100 m', () => {
    const fee = (distanceM: number) => {
      const q = quoteDelivery({ distanceM }, rules);
      return q.status === 'ok' ? [q.distanceM, q.totalTiyin] : q.status;
    };
    expect(fee(0)).toEqual([0, 700_000]);
    expect(fee(2000)).toEqual([2000, 700_000]);
    // 2 099 m is still 2.0 km: rounding is always in the customer's favour.
    expect(fee(2099)).toEqual([2000, 700_000]);
    expect(fee(2100)).toEqual([2100, 1_000_000]);
    expect(fee(4050)).toEqual([4000, 1_000_000]);
    expect(fee(7000)).toEqual([7000, 1_400_000]);
    expect(fee(12_099)).toEqual([12_000, 2_000_000]);
  });

  it('hands a distance beyond the last tier to the dispatcher', () => {
    expect(quoteDelivery({ distanceM: 12_100 }, rules)).toEqual({
      status: 'needs_dispatcher',
      distanceM: 12_100,
    });
  });

  it('adds the surcharges and names each one', () => {
    const q = quoteDelivery(
      { distanceM: 3000, weightG: 15_001, errand: true, byOperator: true },
      rules,
    );
    expect(q).toEqual({
      status: 'ok',
      distanceM: 3000,
      baseFeeTiyin: 1_000_000,
      surcharges: [
        { kind: 'heavy', amountTiyin: 500_000 },
        { kind: 'errand', amountTiyin: 500_000 },
        { kind: 'operator', amountTiyin: 100_000 },
      ],
      totalTiyin: 2_100_000,
      customerPaysTiyin: 2_100_000,
      merchantPaysTiyin: 0,
    });
    // Exactly 15 kg is not "more than 15 kg".
    expect(quoteDelivery({ distanceM: 3000, weightG: 15_000 }, rules)).toMatchObject({
      surcharges: [],
      totalTiyin: 1_000_000,
    });
  });

  it('shows the customer zero when the merchant pays for the delivery', () => {
    expect(quoteDelivery({ distanceM: 5000, merchantPays: true }, rules)).toMatchObject({
      totalTiyin: 1_400_000,
      customerPaysTiyin: 0,
      merchantPaysTiyin: 1_400_000,
    });
  });

  it('estimates the road from the straight line', () => {
    // One thousandth of a degree of latitude is about 111 m anywhere on Earth.
    const m = straightLineMeters({ lat: 40.1, lon: 67.84 }, { lat: 40.11, lon: 67.84 });
    expect(m).toBeGreaterThan(1105);
    expect(m).toBeLessThan(1118);
    expect(straightLineMeters({ lat: 40.1, lon: 67.84 }, { lat: 40.1, lon: 67.84 })).toBe(0);
    expect(estimateRoadMeters(1000, 1300)).toBe(1300);
    expect(estimateRoadMeters(1111, 1300)).toBe(1444);
  });
});

describePg('@mezon/cloud - delivery quote route', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  const idGen = new DeterministicUuidV7Generator();
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(1_796_000_000_000n) };
  const REGION = '01940000-0000-7000-8000-000000000003';
  const OTHER_REGION = '01940000-0000-7000-8000-000000000004';
  const region = { kind: 'region', id: REGION } as const;
  const actor = { id: 'test', name: 'Test' };
  const from = { lat: 40.1, lon: 67.84 };
  // About 1 112 m north: 1 445 m by the road factor, priced as 1 400 m.
  const to = { lat: 40.11, lon: 67.84 };
  const quote = (body: Record<string, unknown>) =>
    server.inject({ method: 'POST', url: '/api/v1/delivery/quote', payload: body });

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-delivery-app-password-1234567';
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
    server = Fastify();
    registerDeliveryRoutes(server, { settings, clock });
    await server.ready();
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('does not exist until the delivery module is switched on', async () => {
    const res = await quote({ from, to, regionId: REGION });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'DELIVERY_NOT_AVAILABLE' });
  });

  it('prices a delivery where the module is on, and only there', async () => {
    await settings.set({ key: MODULE_SETTINGS.delivery.key, scope: region, value: true, actor });
    const res = await quote({ from, to, regionId: REGION, weightG: 20_000 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      distanceSource: 'estimate',
      quote: {
        status: 'ok',
        distanceM: 1400,
        baseFeeTiyin: 700_000,
        surcharges: [{ kind: 'heavy', amountTiyin: 500_000 }],
        totalTiyin: 1_200_000,
        customerPaysTiyin: 1_200_000,
      },
    });
    expect((await quote({ from, to, regionId: OTHER_REGION })).statusCode).toBe(404);
  });

  it('follows the fee table of the region', async () => {
    await settings.set({
      key: DELIVERY_PRICING_SETTINGS.tiers.key,
      scope: region,
      value: [{ upToM: 1000, feeTiyin: 500_000 }],
      actor,
      // A fee change normally waits out its notice; the test changes it at once.
      urgent: true,
      note: 'test',
    });
    const res = await quote({ from, to, regionId: REGION });
    expect(res.json()).toMatchObject({ quote: { status: 'needs_dispatcher', distanceM: 1400 } });
  });

  it('refuses a malformed request and a client that tries to set the price flags', async () => {
    expect((await quote({ from, to: { lat: 91, lon: 0 } })).statusCode).toBe(400);
    expect((await quote({ from, to, merchantPays: true })).statusCode).toBe(400);
    expect((await quote({ from, to, byOperator: true })).statusCode).toBe(400);
  });

  it('rejects a fee table that is not in ascending order', async () => {
    await expect(
      settings.set({
        key: DELIVERY_PRICING_SETTINGS.tiers.key,
        scope: region,
        value: [
          { upToM: 4000, feeTiyin: 1 },
          { upToM: 2000, feeTiyin: 2 },
        ],
        actor,
        urgent: true,
        note: 'test',
      }),
    ).rejects.toThrow();
  });
});
