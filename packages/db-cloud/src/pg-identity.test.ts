import { unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../ops/provision-app-role.mjs';
import {
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  findAccountByPhone,
  findSessionByTokenHash,
  migrateCloudDatabase,
  withPgAccountContext,
  withPgTenantContext,
} from './index.js';
import { shouldRunPgTests } from './pg-test-helper.js';
import {
  accountLoginCodes,
  accountMemberships,
  accountSessions,
  accounts,
  platformRegions,
} from './schema/index.js';

const schema = {
  accounts,
  accountSessions,
  accountMemberships,
  accountLoginCodes,
  platformRegions,
};

const describePg = shouldRunPgTests() ? describe : describe.skip;

describePg('@mezon/db-cloud - unified account isolation (phase 0)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool<typeof schema>>;
  let appConn: ReturnType<typeof createCloudPgPool<typeof schema>>;

  const idGen = new DeterministicUuidV7Generator();
  const alice = idGen.nextId();
  const bob = idGen.nextId();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const aliceSession = idGen.nextId();
  const nowMs = unixMsFromBigInt(1_700_000_000_000n);
  const common = { createdAtMs: nowMs, updatedAtMs: nowMs };

  async function createAccount(id: typeof alice, phone: string): Promise<void> {
    await withPgAccountContext(
      appConn.pool,
      id,
      async (tx) => {
        await tx.insert(accounts).values({ id, phone, ...common });
        await tx
          .insert(accountMemberships)
          .values({ id: idGen.nextId(), accountId: id, kind: 'customer', ...common });
      },
      schema,
    );
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri(), schema });
    const testAppPassword = 'test-mezon-app-password-secret-1234';
    process.env.MEZON_APP_DB_PASSWORD = testAppPassword;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);

    const appConnUri = new URL(container.getConnectionUri());
    appConnUri.username = PG_APP_ROLE_NAME;
    appConnUri.password = testAppPassword;
    appConn = createCloudPgPool({ connectionString: appConnUri.toString(), schema });

    await createAccount(alice, '+998901111111');
    await createAccount(bob, '+998902222222');
    await withPgAccountContext(
      appConn.pool,
      alice,
      async (tx) => {
        await tx.insert(accountSessions).values({
          id: aliceSession,
          accountId: alice,
          tokenHash: 'hash-current',
          prevTokenHash: 'hash-previous',
          platform: 'android',
          deviceId: 'device-alice-0000001',
          ip: '10.0.0.1',
          userAgent: 'test',
          expiresAtMs: 1_800_000_000_000n,
          lastSeenAtMs: nowMs,
          ...common,
        });
        await tx.insert(accountMemberships).values({
          id: idGen.nextId(),
          accountId: alice,
          kind: 'org_owner',
          organizationId: orgA,
          ...common,
        });
      },
      schema,
    );
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('shows no account, session or membership without an account context', async () => {
    expect(await appConn.db.select().from(accounts)).toHaveLength(0);
    expect(await appConn.db.select().from(accountSessions)).toHaveLength(0);
    expect(await appConn.db.select().from(accountMemberships)).toHaveLength(0);
  });

  it('shows one account only its own rows', async () => {
    const seen = await withPgAccountContext(
      appConn.pool,
      bob,
      async (tx) => ({
        accounts: await tx.select().from(accounts),
        sessions: await tx.select().from(accountSessions),
        memberships: await tx.select().from(accountMemberships),
      }),
      schema,
    );
    expect(seen.accounts.map((a) => a.id)).toEqual([bob]);
    expect(seen.sessions).toHaveLength(0);
    expect(seen.memberships.map((m) => m.kind)).toEqual(['customer']);
  });

  it('refuses to write a row for another account', async () => {
    await expect(
      withPgAccountContext(
        appConn.pool,
        bob,
        (tx) =>
          tx
            .insert(accountMemberships)
            .values({ id: idGen.nextId(), accountId: alice, kind: 'driver', ...common }),
        schema,
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });

    const changed = await withPgAccountContext(
      appConn.pool,
      bob,
      (tx) =>
        tx
          .update(accounts)
          .set({ displayName: 'hacked' })
          .where(eq(accounts.id, alice))
          .returning(),
      schema,
    );
    expect(changed).toHaveLength(0);
  });

  it('never deletes accounts, sessions or memberships (no DELETE privilege)', async () => {
    await expect(
      withPgAccountContext(appConn.pool, alice, (tx) => tx.delete(accounts), schema),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  it('lets an organization see its own memberships and not another organization', async () => {
    const ofA = await withPgTenantContext(
      appConn.pool,
      orgA,
      (tx) => tx.select().from(accountMemberships),
      schema,
    );
    expect(ofA.map((m) => m.kind)).toEqual(['org_owner']);
    const ofB = await withPgTenantContext(
      appConn.pool,
      orgB,
      (tx) => tx.select().from(accountMemberships),
      schema,
    );
    expect(ofB).toHaveLength(0);
  });

  it('keeps one live account per phone and one membership per scope', async () => {
    await expect(createAccount(idGen.nextId(), '+998901111111')).rejects.toMatchObject({
      cause: { code: '23505' },
    });
    await expect(
      withPgAccountContext(
        appConn.pool,
        alice,
        (tx) =>
          tx
            .insert(accountMemberships)
            .values({ id: idGen.nextId(), accountId: alice, kind: 'customer', ...common }),
        schema,
      ),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
  });

  it('requires an organization exactly for organization roles', async () => {
    await expect(
      withPgAccountContext(
        appConn.pool,
        alice,
        (tx) =>
          tx
            .insert(accountMemberships)
            .values({ id: idGen.nextId(), accountId: alice, kind: 'org_staff', ...common }),
        schema,
      ),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
  });

  it('answers the two pre-auth lookups and nothing else', async () => {
    expect(await findAccountByPhone(appConn.pool, '+998901111111')).toEqual({
      accountId: alice,
      status: 'active',
    });
    expect(await findAccountByPhone(appConn.pool, '+998909999999')).toBeNull();

    expect(await findSessionByTokenHash(appConn.pool, 'hash-current')).toEqual({
      sessionId: aliceSession,
      accountId: alice,
      matched: 'current',
    });
    expect((await findSessionByTokenHash(appConn.pool, 'hash-previous'))?.matched).toBe('previous');
    expect(await findSessionByTokenHash(appConn.pool, 'unknown')).toBeNull();
  });

  it('frees the phone when an account is archived', async () => {
    const carol = idGen.nextId();
    await createAccount(carol, '+998903333333');
    await withPgAccountContext(
      appConn.pool,
      carol,
      (tx) => tx.update(accounts).set({ status: 'archived' }).where(eq(accounts.id, carol)),
      schema,
    );
    expect(await findAccountByPhone(appConn.pool, '+998903333333')).toBeNull();
    await createAccount(idGen.nextId(), '+998903333333');
  });

  it('seeds the first region tree as draft and keeps regions read-only for the app', async () => {
    const regions = await appConn.db.select().from(platformRegions);
    expect(regions.map((r) => r.code).sort()).toEqual(['uz', 'uz-sa', 'uz-sa-kattaqorgon-sh']);
    expect(new Set(regions.map((r) => r.status))).toEqual(new Set(['draft']));
    await expect(appConn.db.update(platformRegions).set({ status: 'open' })).rejects.toMatchObject({
      cause: { code: '42501' },
    });
  });

  it('lets the app keep and purge one-time codes before anyone is signed in', async () => {
    const id = idGen.nextId();
    await appConn.db.insert(accountLoginCodes).values({
      id,
      phone: '+998901111111',
      purpose: 'login',
      codeHash: 'h',
      channel: 'test',
      deviceId: 'device-alice-0000001',
      ip: '10.0.0.1',
      expiresAtMs: 1_700_000_300_000n,
      ...common,
    });
    expect(await appConn.db.select().from(accountLoginCodes)).toHaveLength(1);
    await appConn.db.delete(accountLoginCodes).where(eq(accountLoginCodes.id, id));
    expect(await appConn.db.select().from(accountLoginCodes)).toHaveLength(0);
  });
});
