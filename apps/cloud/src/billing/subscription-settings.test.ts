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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { SUBSCRIPTION_SETTINGS, loadSubscriptionTerms } from './subscription-settings.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describePg('@mezon/cloud - subscription terms are settings', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const DAY = 86_400_000n;
  const ORG = '01940000-0000-7000-8000-00000000aaaa';
  const actor = { id: 'test', name: 'Test' };
  const platform = { kind: 'platform', id: null } as const;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-billing-app-password-12345678';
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
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('starts from the confirmed values', async () => {
    const terms = await loadSubscriptionTerms(settings);
    expect(terms).toMatchObject({
      trialDays: 30,
      graceDays: 7,
      extraStoreMonthlyPriceTiyin: 5_900_000,
      yearlyFreeMonths: 2,
    });
    expect(terms.plans.start).toEqual({
      monthlyPriceTiyin: 0,
      yearlyPriceTiyin: 0,
      maxStores: 1,
      maxDevices: 1,
      maxProducts: 300,
    });
    expect(terms.plans.business).toMatchObject({
      monthlyPriceTiyin: 14_900_000,
      yearlyPriceTiyin: 149_000_000,
      maxProducts: null,
    });
    expect(terms.plans.pro).toMatchObject({ monthlyPriceTiyin: 39_900_000, maxStores: null });
  });

  it('lets one merchant have its own trial and limits', async () => {
    await settings.set({
      key: SUBSCRIPTION_SETTINGS.trialDays.key,
      scope: { kind: 'organization', id: ORG },
      value: 90,
      actor,
    });
    await settings.set({
      key: SUBSCRIPTION_SETTINGS.plans.start.maxProducts.key,
      scope: { kind: 'organization', id: ORG },
      value: 1000,
      actor,
    });
    const own = await loadSubscriptionTerms(settings, { organizationId: ORG });
    expect(own.trialDays).toBe(90);
    expect(own.plans.start.maxProducts).toBe(1000);
    const others = await loadSubscriptionTerms(settings);
    expect(others.trialDays).toBe(30);
    expect(others.plans.start.maxProducts).toBe(300);
  });

  it('announces a price change in advance and applies it on its date', async () => {
    const key = SUBSCRIPTION_SETTINGS.plans.business.monthlyPriceTiyin.key;
    await expect(
      settings.set({ key, scope: platform, value: 17_900_000, actor }),
    ).rejects.toMatchObject({ code: 'NOTICE_TOO_SHORT' });
    await settings.set({
      key,
      scope: platform,
      value: 17_900_000,
      effectiveFromMs: unixMsFromBigInt(now + 31n * DAY),
      actor,
    });
    expect((await loadSubscriptionTerms(settings)).plans.business.monthlyPriceTiyin).toBe(
      14_900_000,
    );
    now += 32n * DAY;
    await settings.set({
      key: SUBSCRIPTION_SETTINGS.yearlyFreeMonths.key,
      scope: platform,
      value: 3,
      actor,
    });
    expect((await loadSubscriptionTerms(settings)).plans.business).toMatchObject({
      monthlyPriceTiyin: 17_900_000,
      yearlyPriceTiyin: 17_900_000 * 9,
    });
  });
});
