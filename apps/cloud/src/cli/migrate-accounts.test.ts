import {
  CloudTenantStore,
  IdentityStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { runMigrateAccountsCommand } from './migrate-accounts.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describePg('@mezon/cloud - CLI accounts:migrate (specification 18.11)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;

  const idGen = new DeterministicUuidV7Generator();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const ownerA = idGen.nextId();
  const ownerB = idGen.nextId();
  const hubOwnerA = idGen.nextId();
  const cashierA = idGen.nextId();
  const cashierNoPhone = idGen.nextId();
  const nowMs = unixMsFromBigInt(1_800_000_000_000n);
  const DAY_MS = 86_400_000n;

  const OWNER_A_PHONE = '+998901234567';
  const CASHIER_PHONE = '+998911112233';
  const OWNER_B_PHONE = '+998933334455';
  const phoneList = () =>
    [
      'source,organization_id,name,phone',
      `cabinet,,owner_a@guzar.uz,${OWNER_A_PHONE}`,
      `kassa,${orgA},kassir1,${CASHIER_PHONE}`,
      `cabinet,,owner_b@guzar.uz,${OWNER_B_PHONE}`,
      `kassa,${orgA},kassir2,  # cashier, phone not known yet`,
    ].join('\n');

  async function run(
    command: string,
    args: Record<string, string>,
    list: string = phoneList(),
  ): Promise<string[]> {
    const lines: string[] = [];
    await runMigrateAccountsCommand(command, args, {
      pool: adminConn.pool,
      readFile: () => Promise.resolve(list),
      nowMs: () => nowMs,
      log: (line) => lines.push(line),
    });
    return lines;
  }

  async function count(table: string): Promise<number> {
    const res = await adminConn.pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${table}`,
    );
    return Number(res.rows[0]?.n ?? 0);
  }

  async function memberships(): Promise<
    {
      kind: string;
      status: string;
      organization_id: string | null;
      phone: string;
      legacy_cloud_user_id: string | null;
      legacy_hub_user_id: string | null;
      grace: bigint | null;
    }[]
  > {
    const res = await adminConn.pool.query<{
      kind: string;
      status: string;
      organization_id: string | null;
      phone: string;
      legacy_cloud_user_id: string | null;
      legacy_hub_user_id: string | null;
      grace: bigint | null;
    }>(
      `SELECT m.kind, m.status, m.organization_id::text, a.phone, m.legacy_cloud_user_id,
              m.legacy_hub_user_id, m.second_factor_grace_until_ms AS grace
         FROM account_memberships m JOIN accounts a ON a.id = m.account_id
        WHERE m.kind <> 'customer'
        ORDER BY a.phone, m.kind`,
    );
    return res.rows;
  }

  async function insertKassaUser(
    id: UuidV7,
    organizationId: UuidV7,
    username: string,
    role: string,
  ): Promise<void> {
    await adminConn.pool.query(
      `INSERT INTO users (id, organization_id, device_id, hlc, created_at_ms, updated_at_ms,
                          username, full_name, role, is_active)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $7, $8, true)`,
      [id, organizationId, idGen.nextId(), '0'.repeat(58), nowMs, username, `${username} F.`, role],
    );
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    process.env.MEZON_APP_DB_PASSWORD = 'test-migrate-accounts-password-1';
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = 'test-migrate-accounts-password-1';
    appConn = createCloudPgPool({ connectionString: appUri.toString() });

    const tenants = new CloudTenantStore(adminConn.pool);
    for (const [organizationId, ownerUserId, name, login] of [
      [orgA, ownerA, 'A do‘kon', 'owner_a@guzar.uz'],
      [orgB, ownerB, 'B do‘kon', 'owner_b@guzar.uz'],
    ] as const) {
      await tenants.createOrganizationWithStoreAndOwner({
        organizationId,
        storeId: idGen.nextId(),
        ownerUserId,
        loginIdentityId: idGen.nextId(),
        organizationName: name,
        storeName: 'Bosh',
        storeCode: 'main',
        ownerUsername: 'Administrator',
        ownerLogin: login,
        passwordHash: 'not-a-real-hash',
        nowMs,
      });
    }
    // Organization A: the cabinet owner is also the kassa owner, plus two cashiers.
    await insertKassaUser(hubOwnerA, orgA, 'admin', 'owner');
    await insertKassaUser(cashierA, orgA, 'kassir1', 'cashier');
    await insertKassaUser(cashierNoPhone, orgA, 'kassir2', 'cashier');
    await adminConn.pool.query(`UPDATE cloud_users SET hub_user_id = $2 WHERE id = $1`, [
      ownerA,
      hubOwnerA,
    ]);
  }, 180_000);

  afterAll(async () => {
    if (appConn) await appConn.close();
    if (adminConn) await adminConn.close();
    if (container) await container.stop();
  });

  it('refuses the application role: it would see no organization and report nothing to do', async () => {
    await expect(
      runMigrateAccountsCommand('link', { phones: 'x' }, { pool: appConn.pool, log: () => {} }),
    ).rejects.toThrow(/DATABASE_ADMIN_URL/);
  });

  it('template lists everyone who still needs a phone, one line per person', async () => {
    const lines = await run('template', {});
    expect(lines[0]).toBe('source,organization_id,name,phone');
    const rows = lines.filter((l) => !l.startsWith('#') && l !== lines[0]);
    expect(rows.map((l) => l.split(',').slice(0, 3).join(','))).toEqual([
      `cabinet,${orgA},owner_a@guzar.uz`,
      `kassa,${orgA},kassir1`,
      `kassa,${orgA},kassir2`,
      `cabinet,${orgB},owner_b@guzar.uz`,
    ]);
  });

  it('without --apply yes it only reports: no row is written', async () => {
    const lines = await run('link', { phones: 'list.csv' });
    expect(lines.some((l) => l.startsWith('DRY RUN'))).toBe(true);
    expect(lines.some((l) => /accounts created:\s+3$/.test(l))).toBe(true);
    expect(lines.some((l) => /waiting for a phone:\s+1$/.test(l))).toBe(true);
    // The report never shows a whole phone number.
    expect(lines.join('\n')).not.toContain(OWNER_A_PHONE);
    expect(await count('accounts')).toBe(0);
    expect(await count('account_memberships')).toBe(0);
    expect(await count('platform_audit_log')).toBe(0);
  });

  it('one organization first: --org migrates only that one', async () => {
    await run('link', { phones: 'list.csv', org: orgB, apply: 'yes', by: 'Suxrob' });
    expect(await memberships()).toEqual([
      {
        kind: 'org_owner',
        status: 'active',
        organization_id: orgB,
        phone: OWNER_B_PHONE,
        legacy_cloud_user_id: ownerB,
        legacy_hub_user_id: null,
        grace: BigInt(nowMs) + 14n * DAY_MS,
      },
    ]);
    const audit = await adminConn.pool.query<{ admin_login: string; target_org_id: string }>(
      `SELECT admin_login, target_org_id FROM platform_audit_log WHERE action = 'accounts.migrate.link'`,
    );
    expect(audit.rows).toEqual([{ admin_login: 'cli:Suxrob', target_org_id: orgB }]);
  });

  it('links the rest, and running it again creates nothing twice', async () => {
    await run('link', { phones: 'list.csv', apply: 'yes' });
    const after = await memberships();
    expect(
      after.map((m) => [m.phone, m.kind, m.legacy_cloud_user_id, m.legacy_hub_user_id]),
    ).toEqual([
      [OWNER_A_PHONE, 'org_owner', ownerA, hubOwnerA],
      [CASHIER_PHONE, 'org_staff', null, cashierA],
      [OWNER_B_PHONE, 'org_owner', ownerB, null],
    ]);
    // A cashier needs no second factor, so there is no deadline for one.
    expect(after[1]?.grace).toBeNull();
    // Every account also has what a first sign-in gives it: the customer role and the number.
    expect(await count('accounts')).toBe(3);
    expect(await count(`account_memberships WHERE kind = 'customer'`)).toBe(3);
    expect(await count('account_phone_history')).toBe(3);

    const again = await run('link', { phones: 'list.csv', apply: 'yes' });
    expect(again.some((l) => /accounts created:\s+0$/.test(l))).toBe(true);
    expect(again.some((l) => /roles created:\s+0$/.test(l))).toBe(true);
    expect(again.some((l) => /already linked:\s+3$/.test(l))).toBe(true);
    expect(await count('accounts')).toBe(3);
    expect(await count('account_memberships')).toBe(6);
  });

  it('the sign-in code sees the migrated role through the application role', async () => {
    const store = new IdentityStore(appConn.pool);
    const lookup = await store.findAccountByPhone(OWNER_A_PHONE);
    expect(lookup?.status).toBe('active');
    const state = lookup ? await store.getAccountState(lookup.accountId) : null;
    expect(state?.account.displayName).toBe('admin F.');
    expect(state?.memberships.map((m) => [m.kind, m.organizationId])).toEqual([
      ['customer', null],
      ['org_owner', orgA],
    ]);
  });

  it('a number that now belongs to two organizations is reported, not linked', async () => {
    const list = `cabinet,,owner_b@guzar.uz,${OWNER_B_PHONE}\nkassa,${orgA},kassir2,${OWNER_B_PHONE}`;
    const lines = await run('link', { phones: 'list.csv', apply: 'yes' }, list);
    expect(lines.some((l) => l.includes('phone_in_several_organizations'))).toBe(true);
    expect(await count('account_memberships')).toBe(6);

    // The operator confirms it is one person: the second role goes to the same account.
    await run('link', { phones: 'list.csv', apply: 'yes', 'allow-cross-org': 'yes' }, list);
    expect(await count('accounts')).toBe(3);
    expect((await memberships()).filter((m) => m.phone === OWNER_B_PHONE)).toHaveLength(2);
  });

  it('rollback switches the migrated roles of one organization off, resume switches them on', async () => {
    await expect(run('rollback', { apply: 'yes' })).rejects.toThrow(/--org/);

    const dry = await run('rollback', { org: orgA });
    expect(dry.at(-1)).toMatch(/^DRY RUN: 3 /);
    expect((await memberships()).every((m) => m.status === 'active')).toBe(true);

    await run('rollback', { org: orgA, apply: 'yes' });
    const off = await memberships();
    expect(off.filter((m) => m.organization_id === orgA).map((m) => m.status)).toEqual([
      'suspended',
      'suspended',
      'suspended',
    ]);
    expect(off.filter((m) => m.organization_id === orgB).map((m) => m.status)).toEqual(['active']);
    // The old cabinet login was never touched.
    expect(await count(`cloud_users WHERE status = 'active'`)).toBe(2);

    // A switched-off role is still "linked": link does not create a second one beside it.
    await run('link', { phones: 'list.csv', apply: 'yes' });
    expect(await count('account_memberships')).toBe(7);

    await run('resume', { org: orgA, apply: 'yes' });
    expect((await memberships()).every((m) => m.status === 'active')).toBe(true);
  });
});
