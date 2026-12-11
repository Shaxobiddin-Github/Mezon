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
import { SecretBox } from '../settings/secret-box.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  PAYMENT_SETTINGS,
  loadPaymentProviders,
  paymentSecretKey,
  resolvePaymentContractMode,
} from './payment-settings.js';
import { buildReceiptLines, receiptLineProblems } from './receipt-lines.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describe('@mezon/cloud - receipt lines for online payment', () => {
  const ready = { mxik: '10202001001000000', packageCode: '1500001', vatRateBp: 1200 };

  it('says what a product is missing before it can be paid online', () => {
    expect(receiptLineProblems(ready)).toEqual([]);
    expect(receiptLineProblems({ mxik: null, packageCode: ' ', vatRateBp: null })).toEqual([
      'MXIK_MISSING',
      'PACKAGE_CODE_MISSING',
      'VAT_RATE_MISSING',
    ]);
    expect(receiptLineProblems({ ...ready, mxik: '123' })).toEqual(['MXIK_MISSING']);
    // A zero rate is a rate.
    expect(receiptLineProblems({ ...ready, vatRateBp: 0 })).toEqual([]);
  });

  it('computes line totals and the VAT inside them', () => {
    const result = buildReceiptLines([
      { title: 'Non', unitPriceTiyin: 400_000, quantityMilli: 2000, ...ready },
      {
        title: 'Olma',
        unitPriceTiyin: 1_500_000,
        quantityMilli: 1500,
        discountTiyin: 250_000,
        ...ready,
        vatRateBp: 0,
      },
    ]);
    if (!result.ok) throw new Error('expected a receipt');
    expect(result.lines[0]).toMatchObject({ totalTiyin: 800_000, vatTiyin: 85_714 });
    expect(result.lines[1]).toMatchObject({ totalTiyin: 2_000_000, vatTiyin: 0 });
    expect(result.totalTiyin).toBe(2_800_000);
  });

  it('refuses the whole receipt and names the lines that are not ready', () => {
    const result = buildReceiptLines([
      { title: 'Non', unitPriceTiyin: 400_000, quantityMilli: 1000, ...ready },
      { title: 'Choy', unitPriceTiyin: 900_000, quantityMilli: 1000, ...ready, mxik: null },
    ]);
    expect(result).toEqual({
      ok: false,
      problems: [{ index: 1, title: 'Choy', problems: ['MXIK_MISSING'] }],
    });
  });
});

describePg('@mezon/cloud - payment providers are switched on per merchant', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  const idGen = new DeterministicUuidV7Generator();
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(1_796_000_000_000n) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa';
  const OTHER = '01940000-0000-7000-8000-00000000bbbb';
  const org = { kind: 'organization', id: ORG } as const;
  const actor = { id: 'test', name: 'Test' };
  const payme = async (organizationId: string) => {
    const all = await loadPaymentProviders(settings, { organizationId });
    const found = all.find((p) => p.provider === 'payme');
    if (!found) throw new Error('payme missing');
    return found;
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-payments-app-password-1234567';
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
      secretBox: new SecretBox('test-settings-secret-key-0123456789abcdef'),
      cacheTtlMs: 0,
    });
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('offers nothing until a provider is switched on and has keys', async () => {
    expect(await loadPaymentProviders(settings, { organizationId: ORG })).toEqual([
      {
        provider: 'payme',
        environment: 'sandbox',
        contractMode: 'seller',
        enabled: false,
        hasCredentials: false,
        available: false,
      },
      {
        provider: 'click',
        environment: 'sandbox',
        contractMode: 'seller',
        enabled: false,
        hasCredentials: false,
        available: false,
      },
    ]);
    await settings.set({ key: PAYMENT_SETTINGS.payme.enabled.key, scope: org, value: true, actor });
    expect(await payme(ORG)).toMatchObject({ enabled: true, available: false });
  });

  it('uses the keys of the shop itself, and of the chosen environment only', async () => {
    await settings.setSecret({
      key: paymentSecretKey('payme', 'sandbox'),
      scope: org,
      value: '{"merchantId":"test-id","key":"test-key"}',
      actor,
    });
    expect(await payme(ORG)).toMatchObject({ environment: 'sandbox', available: true });
    // Another shop has neither the switch nor the keys.
    expect(await payme(OTHER)).toMatchObject({ enabled: false, hasCredentials: false });

    // Going live does not reuse the sandbox keys.
    await settings.set({
      key: PAYMENT_SETTINGS.payme.environment.key,
      scope: { kind: 'platform', id: null },
      value: 'live',
      actor,
    });
    expect(await payme(ORG)).toMatchObject({
      environment: 'live',
      hasCredentials: false,
      available: false,
    });
    expect(
      JSON.stringify(await loadPaymentProviders(settings, { organizationId: ORG })),
    ).not.toContain('test-key');
  });

  it('keeps the platform contract mode locked until the legal opinion is recorded', async () => {
    const platform = { kind: 'platform', id: null } as const;
    const at = { organizationId: OTHER };
    expect(await resolvePaymentContractMode(settings, at)).toEqual({
      mode: 'seller',
      requested: 'seller',
      lockedByLegal: false,
    });
    // Choosing the mode alone changes nothing.
    await settings.set({
      key: PAYMENT_SETTINGS.contractMode.key,
      scope: platform,
      value: 'platform',
      actor,
    });
    expect(await resolvePaymentContractMode(settings, at)).toEqual({
      mode: 'seller',
      requested: 'platform',
      lockedByLegal: true,
    });
    // "Received" without the document's reference and date is not a record.
    const opinion = PAYMENT_SETTINGS.platformContractLegalOpinion.key;
    await settings.set({
      key: opinion,
      scope: platform,
      value: { received: true, reference: null, date: null },
      actor,
    });
    expect((await resolvePaymentContractMode(settings, at)).mode).toBe('seller');
    // The opinion is a platform decision: a shop cannot record it for itself.
    await expect(
      settings.set({
        key: opinion,
        scope: { kind: 'organization', id: OTHER },
        value: { received: true, reference: 'X-1', date: '2026-12-01' },
        actor,
      }),
    ).rejects.toThrow();

    await settings.set({
      key: opinion,
      scope: platform,
      value: { received: true, reference: 'Yurist xulosasi 12', date: '2026-12-20' },
      actor,
    });
    expect(await resolvePaymentContractMode(settings, at)).toEqual({
      mode: 'platform',
      requested: 'platform',
      lockedByLegal: false,
    });
    // Under the platform's contract a shop's own keys do not make a provider available.
    await settings.set({
      key: PAYMENT_SETTINGS.payme.environment.key,
      scope: platform,
      value: 'sandbox',
      actor,
    });
    expect(await payme(ORG)).toMatchObject({
      contractMode: 'platform',
      enabled: true,
      hasCredentials: false,
      available: false,
    });
    await settings.set({
      key: PAYMENT_SETTINGS.contractMode.key,
      scope: platform,
      value: 'seller',
      actor,
    });
    expect(await payme(ORG)).toMatchObject({ contractMode: 'seller', available: true });
  });
});
