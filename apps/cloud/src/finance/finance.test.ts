import {
  CloudFinanceStore,
  CloudLedgerStore,
  type DeliveryOrderRow,
  PG_APP_ROLE_NAME,
  PG_PLATFORM_ROLE_NAME,
  createCloudPgPool,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { runCloudMigrations } from '../cli/migrate.js';
import { LedgerService } from '../delivery/ledger.js';
import type { SettingDefinition } from '../settings/registry.js';
import type { SettingsService } from '../settings/settings-service.js';
import { FINANCE_SETTINGS, FinanceError, FinanceService } from './finance.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

/** Settings with the defaults, plus what a test switches. */
function settingsWith(over: Record<string, unknown> = {}): SettingsService {
  return {
    get: <T>(d: SettingDefinition<T>): Promise<T> =>
      Promise.resolve(d.key in over ? (over[d.key] as T) : d.defaultValue),
  } as unknown as SettingsService;
}
const ON = {
  [FINANCE_SETTINGS.reportsEnabled.key]: true,
  [FINANCE_SETTINGS.payoutsEnabled.key]: true,
};
const now = BigInt(Date.UTC(2026, 11, 3, 9, 0));
const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (err) {
    if (err instanceof FinanceError) return err.code;
    throw err;
  }
  return 'NO_ERROR';
};

describe('@mezon/cloud - finance rules', () => {
  const neverStore = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error('the store must not be reached');
      },
    },
  ) as CloudFinanceStore;
  const payout = {
    amountTiyin: 5_000_000n,
    recipientKind: 'customer' as const,
    recipientId: null,
    orderId: null,
    regionId: null,
    reason: 'Buyurtma yo‘lda shikastlandi',
  };

  it('is switched off until the platform switches it on', async () => {
    const f = new FinanceService({ store: neverStore, settings: settingsWith(), clock });
    const range = { groupBy: 'day' as const, fromDay: '2026-12-01', toDay: '2026-12-03' };
    expect(await codeOf(f.revenue(range))).toBe('REPORTS_OFF');
    expect(await codeOf(f.riskFund())).toBe('REPORTS_OFF');
    expect(await codeOf(f.requestPayout(payout, 'platform_admin:a'))).toBe('PAYOUTS_OFF');
    expect(
      await codeOf(f.decidePayout({ id: 'x', approve: true, decidedBy: 'b', note: null })),
    ).toBe('PAYOUTS_OFF');
  });

  it('refuses a wrong or too long period, a short reason and a sum over the limit', async () => {
    const f = new FinanceService({ store: neverStore, settings: settingsWith(ON), clock });
    const day = { groupBy: 'day' as const };
    expect(await codeOf(f.revenue({ ...day, fromDay: '2026-12-03', toDay: '2026-12-01' }))).toBe(
      'RANGE_INVALID',
    );
    expect(await codeOf(f.revenue({ ...day, fromDay: '2026-01-01', toDay: '2026-12-01' }))).toBe(
      'RANGE_TOO_LONG',
    );
    expect(await codeOf(f.requestPayout({ ...payout, reason: 'qisqa' }, 'a'))).toBe(
      'REASON_TOO_SHORT',
    );
    expect(await codeOf(f.requestPayout({ ...payout, amountTiyin: 100_000_001n }, 'a'))).toBe(
      'AMOUNT_TOO_LARGE',
    );
  });
});

describePg('@mezon/cloud - finance reports in PostgreSQL', { timeout: 30_000 }, () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let platformConn: ReturnType<typeof createCloudPgPool>;
  let ledgerStore: CloudLedgerStore;
  let finance: FinanceService;
  const idGen = new DeterministicUuidV7Generator();
  const DAY = '2026-12-03';
  const range = { fromDay: '2026-12-01', toDay: '2026-12-31' };
  const ORG_A = '01940000-0000-7000-8000-00000000aaaa';
  const ORG_B = '01940000-0000-7000-8000-00000000bbbb';
  const REGION_A = '01940000-0000-7000-8000-0000000000a1';
  const REGION_B = '01940000-0000-7000-8000-0000000000b1';
  const STORE = '01940000-0000-7000-8000-000000000051';
  const DRIVER = '01940000-0000-7000-8000-0000000000d1';
  const ASKER = 'platform_admin:asker';
  const APPROVER = 'platform_admin:approver';

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-finance-app-password-12345678';
    const platformPw = 'test-finance-platform-password-1234';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await runCloudMigrations(container.getConnectionUri(), {
      MEZON_APP_DB_PASSWORD: appPw,
      MEZON_PLATFORM_DB_PASSWORD: platformPw,
    });
    const uriFor = (user: string, password: string) => {
      const uri = new URL(container.getConnectionUri());
      uri.username = user;
      uri.password = password;
      return uri.toString();
    };
    appConn = createCloudPgPool({ connectionString: uriFor(PG_APP_ROLE_NAME, appPw) });
    platformConn = createCloudPgPool({
      connectionString: uriFor(PG_PLATFORM_ROLE_NAME, platformPw),
    });
    ledgerStore = new CloudLedgerStore(appConn.pool, () => idGen.nextId());
    finance = new FinanceService({
      store: new CloudFinanceStore(platformConn.pool, () => idGen.nextId()),
      settings: settingsWith(ON),
      clock,
    });

    await adminConn.pool.query(
      `INSERT INTO platform_regions (id, created_at_ms, updated_at_ms, parent_id, kind, code, name_json)
       VALUES ($1, 1, 1, NULL, 'country', 'aa', '{"uz":"A hudud"}'), ($2, 1, 1, NULL, 'country', 'bb', '{"uz":"B hudud"}')`,
      [REGION_A, REGION_B],
    );
    await adminConn.pool.query(
      `INSERT INTO cloud_organizations (id, organization_id, created_at_ms, updated_at_ms, name)
       VALUES ($1, $1, 1, 1, 'Oshxona A'), ($2, $2, 1, 1, 'Do''kon B')`,
      [ORG_A, ORG_B],
    );
    // Two delivered cash orders by a platform driver: a large one in region A, a small one in B.
    const ledger = new LedgerService({ store: ledgerStore, settings: settingsWith(), clock });
    const orders = [
      { org: ORG_A, region: REGION_A, goods: 8_500_000n },
      { org: ORG_B, region: REGION_B, goods: 2_000_000n },
    ];
    for (const o of orders) {
      const id = idGen.nextId();
      await adminConn.pool.query(
        `INSERT INTO delivery_orders (id, organization_id, created_at_ms, updated_at_ms, store_id,
                region_id, source, status, status_changed_at_ms, customer_phone, goods_total_tiyin,
                delivery_fee_tiyin, customer_delivery_fee_tiyin, courier_account_id, courier_kind)
         VALUES ($1, $2, 1, 1, $3, $4, 'customer', 'delivered', 1, '+998900000000', $5, 1000000,
                1000000, $6, 'platform')`,
        [id, o.org, STORE, o.region, o.goods, DRIVER],
      );
      const posted = await ledger.orderMoved({
        id,
        organizationId: o.org,
        regionId: o.region,
        source: 'customer',
        status: 'delivered',
        paymentMethod: 'cash',
        courierAccountId: DRIVER,
        courierKind: 'platform',
        goodsTotalTiyin: o.goods,
        deliveryFeeTiyin: 1_000_000n,
        customerDeliveryFeeTiyin: 1_000_000n,
      } as unknown as DeliveryOrderRow);
      expect(posted).toBe(true);
    }
  }, 180_000);

  afterAll(async () => {
    await platformConn?.pool.end();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('reports the fees by day, and the parts add up to the whole', async () => {
    const r = await finance.revenue({ groupBy: 'day', ...range });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      key: DAY,
      orders: 2,
      courierFeesTiyin: 200_000n,
      merchantFeesTiyin: 300_000n,
      platformIncomeTiyin: 400_000n,
      riskFundTiyin: 100_000n,
      totalFeesTiyin: 500_000n,
    });
    expect(r.total.totalFeesTiyin).toBe(r.total.platformIncomeTiyin + r.total.riskFundTiyin);
    const empty = await finance.revenue({
      groupBy: 'day',
      fromDay: '2026-11-01',
      toDay: '2026-11-30',
    });
    expect(empty.rows).toEqual([]);
    expect(empty.total.totalFeesTiyin).toBe(0n);
  });

  it('reports the same money by region and by merchant, with names', async () => {
    const byRegion = await finance.revenue({ groupBy: 'region', ...range });
    expect(byRegion.rows.map((x) => [x.key, x.totalFeesTiyin])).toEqual([
      [REGION_A, 300_000n],
      [REGION_B, 200_000n],
    ]);
    expect(byRegion.rows[0]?.label).toContain('A hudud');
    const byMerchant = await finance.revenue({ groupBy: 'merchant', ...range });
    expect(byMerchant.rows.map((x) => [x.key, x.label, x.merchantFeesTiyin])).toEqual([
      [ORG_A, 'Oshxona A', 200_000n],
      [ORG_B, "Do'kon B", 100_000n],
    ]);
    expect(byMerchant.total).toEqual(byRegion.total);
    const onlyB = await finance.revenue({ groupBy: 'day', ...range, regionId: REGION_B });
    expect(onlyB.total.totalFeesTiyin).toBe(200_000n);
    const onlyA = await finance.revenue({ groupBy: 'day', ...range, organizationId: ORG_A });
    expect(onlyA.total.totalFeesTiyin).toBe(300_000n);
  });

  it('pays out of the risk fund only with a reason and a second person', async () => {
    expect(await finance.riskFund()).toMatchObject({ balanceTiyin: 100_000n, paidOutTiyin: 0n });
    const request = {
      amountTiyin: 60_000n,
      recipientKind: 'merchant' as const,
      recipientId: ORG_A,
      orderId: null,
      regionId: REGION_A,
      reason: 'Haydovchi buyurtmani yetkazmadi, tovar yo‘qoldi',
    };
    const asked = await finance.requestPayout(request, ASKER);
    expect(asked.status).toBe('requested');
    // Asking moves no money.
    expect(await finance.riskFund()).toMatchObject({
      balanceTiyin: 100_000n,
      pendingTiyin: 60_000n,
      pendingCount: 1,
    });
    const decide = (id: string, approve: boolean, decidedBy: string) =>
      finance.decidePayout({ id, approve, decidedBy, note: approve ? null : 'Asos yetarli emas' });
    expect(await codeOf(decide(asked.id, true, ASKER))).toBe('SAME_PERSON');

    const approved = await decide(asked.id, true, APPROVER);
    expect(approved).toMatchObject({ status: 'approved', decidedBy: APPROVER });
    expect(await finance.riskFund()).toMatchObject({
      balanceTiyin: 40_000n,
      contributedTiyin: 100_000n,
      paidOutTiyin: 60_000n,
      pendingCount: 0,
    });
    // The merchant owed 200 000 of fees; the payment takes 60 000 off that debt.
    expect(await ledgerStore.balance('merchant_account', ORG_A)).toBe(-140_000n);
    expect(await ledgerStore.totalOfAllLines()).toBe(0n);
    expect(await codeOf(decide(asked.id, true, APPROVER))).toBe('ALREADY_DECIDED');
    expect(await codeOf(decide(asked.id, false, APPROVER))).toBe('ALREADY_DECIDED');

    // The fund never goes below zero, and a rejected request moves nothing.
    const tooMuch = await finance.requestPayout({ ...request, amountTiyin: 50_000n }, ASKER);
    expect(await codeOf(decide(tooMuch.id, true, APPROVER))).toBe('INSUFFICIENT_FUND');
    const rejected = await decide(tooMuch.id, false, APPROVER);
    expect(rejected).toMatchObject({ status: 'rejected', decisionNote: 'Asos yetarli emas' });
    expect((await finance.riskFund()).balanceTiyin).toBe(40_000n);
    expect(await codeOf(decide(idGen.nextId(), true, APPROVER))).toBe('NOT_FOUND');

    const list = await finance.listPayouts({ limit: 10, offset: 0 });
    expect(list.map((p) => p.status).sort()).toEqual(['approved', 'rejected']);
    expect(await finance.listPayouts({ status: 'approved', limit: 10, offset: 0 })).toHaveLength(1);
    // Payments out of the fund are not revenue: the fee report is unchanged.
    const r = await finance.revenue({ groupBy: 'day', ...range });
    expect(r.total).toMatchObject({ totalFeesTiyin: 500_000n, riskFundTiyin: 100_000n });
  });

  it('keeps payout requests away from the tenant role and the journal append-only', async () => {
    await expect(appConn.pool.query('SELECT 1 FROM risk_fund_payouts')).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      platformConn.pool.query('UPDATE ledger_entries SET amount_tiyin = 1'),
    ).rejects.toThrow(/permission denied/);
    await expect(platformConn.pool.query('DELETE FROM risk_fund_payouts')).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      platformConn.pool.query('UPDATE risk_fund_payouts SET amount_tiyin = 1'),
    ).rejects.toThrow(/permission denied/);
  });
});
