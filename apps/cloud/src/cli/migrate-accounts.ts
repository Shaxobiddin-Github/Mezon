import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { SECOND_FACTOR_MEMBERSHIP_KINDS } from '@mezon/contracts';
import {
  CloudSettingsStore,
  PlatformStore,
  createCloudPgPool,
  type withPgTenantContext,
} from '@mezon/db-cloud';
import {
  MonotonicUuidV7Generator,
  type UnixMs,
  type UuidV7,
  parseUuidV7,
  unixMsFromBigInt,
} from '@mezon/domain';
import { IDENTITY_SETTINGS, createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  type ExistingAccount,
  type ExistingMembership,
  type LegacyUser,
  type MigrationPlan,
  type PhoneListRow,
  maskPhone,
  parsePhoneList,
  planAccountMigration,
  summarizePlan,
} from './migrate-accounts-plan.js';

/**
 * Links the existing cabinet users (`cloud_users`) and kassa users (`users`) to unified accounts
 * (specification 18.11). Nothing is written unless `--apply yes` is given: without it every
 * command only reports what it would do.
 *
 *   accounts:migrate template [--org ID]                 the phone list to fill in (CSV, to stdout)
 *   accounts:migrate link --phones FILE [--org ID] [--allow-cross-org yes] [--apply yes]
 *   accounts:migrate rollback --org ID [--apply yes]     switch the migrated roles of one organization off
 *   accounts:migrate resume   --org ID [--apply yes]     switch them on again
 *
 * The phone list has one line per person: `source,organization_id,name,phone`, where source is
 * `cabinet` (name = the cabinet login) or `kassa` (name = the kassa username). Neither table has
 * phone numbers, so nobody is linked without a line in that list; the rest link their number at
 * first sign-in.
 *
 * `link` can be run again at any time: a user that is already linked is left alone, so there are
 * never two accounts or two roles for one person. It only adds rows: the cabinet login with a
 * password and the kassa PIN keep working, and `rollback` is enough to undo it for an organization.
 *
 * Needs DATABASE_ADMIN_URL (the `migrate` container has it): the command reads every organization,
 * which the application role is not allowed to do. `--by NAME` names the person running it.
 */
type Pool = ReturnType<typeof createCloudPgPool>['pool'];
type PoolClient = Parameters<Parameters<typeof withPgTenantContext>[2]>[1];

export interface MigrateAccountsDeps {
  readonly pool: Pool;
  readonly readFile?: (path: string) => Promise<string>;
  readonly nowMs?: () => UnixMs;
  readonly log?: (line: string) => void;
}

const LOCK_KEY = 'mezon.accounts_migrate';
const DAY_MS = 86_400_000n;

export async function runMigrateAccountsCommand(
  command: string,
  args: Record<string, string>,
  deps: MigrateAccountsDeps,
): Promise<MigrationPlan | null> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.nowMs ?? (() => unixMsFromBigInt(BigInt(Date.now())));
  const apply = args.apply === 'yes';
  const organizationId = args.org === undefined ? null : parseUuidV7(args.org.trim().toLowerCase());
  const idGen = new MonotonicUuidV7Generator({
    clock: { now: () => unixMsFromBigInt(BigInt(Date.now())) },
    random: { nextBytes: (n: number) => randomBytes(n) },
  });
  const actor = `cli:${args.by?.trim() || 'server'}`;
  const audit = (action: string, details: Record<string, string | number | boolean | null>) =>
    new PlatformStore(deps.pool, idGen).appendAudit({
      adminId: null,
      adminLogin: actor,
      action,
      outcome: 'ok',
      targetOrgId: organizationId,
      targetType: 'organization',
      targetId: organizationId ?? 'all',
      ip: 'cli',
      userAgent: 'accounts-migrate-cli',
      details,
      nowMs: now(),
    });

  await assertSeesEveryOrganization(deps.pool);

  if (command === 'template') {
    const state = await inTransaction(deps.pool, false, (client) => loadState(client, []));
    const plan = planAccountMigration({
      ...state,
      phoneRows: [],
      allowedPhonePrefixes: [],
      onlyOrganizationId: organizationId,
    });
    const label = (user: LegacyUser) =>
      `${user.organizationId}|${user.source} ${user.login ?? user.username}`;
    // A kassa user that is somebody's cabinet user is covered by the cabinet line.
    const waiting = new Set(
      plan.outcomes
        .filter((o) => o.result === 'waiting_for_phone')
        .map((o) => `${o.organizationId}|${o.subject.split(' + ')[0] ?? ''}`),
    );
    log('source,organization_id,name,phone');
    let lastOrganization = '';
    const byOrganization = [...state.users].sort((a, b) =>
      a.organizationId < b.organizationId ? -1 : a.organizationId > b.organizationId ? 1 : 0,
    );
    for (const user of byOrganization) {
      if (!waiting.has(label(user))) continue;
      if (user.organizationId !== lastOrganization) {
        lastOrganization = user.organizationId;
        log(`# ${state.organizationNames.get(user.organizationId) ?? ''}`);
      }
      const hint = `${user.role}${user.fullName ? ` ${user.fullName}` : ''}`;
      log(`${user.source},${user.organizationId},${user.login ?? user.username},  # ${hint}`);
    }
    return null;
  }

  if (command === 'link') {
    const path = args.phones;
    if (!path) throw new Error('Missing --phones FILE (make one with the template command)');
    const parsed = parsePhoneList(await (deps.readFile ?? ((p) => readFile(p, 'utf8')))(path));
    const settings = new SettingsService({
      store: new CloudSettingsStore(deps.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock: { nowMs: now },
      secretBox: null,
      cacheTtlMs: 0,
    });
    const [allowedPhonePrefixes, graceDays] = await Promise.all([
      settings.get(IDENTITY_SETTINGS.allowedPhonePrefixes),
      settings.get(IDENTITY_SETTINGS.migratedOwnerSecondFactorGraceDays),
    ]);

    const plan = await inTransaction(deps.pool, apply, async (client) => {
      const state = await loadState(client, parsed.rows);
      const planned = planAccountMigration({
        ...state,
        phoneRows: parsed.rows,
        badLines: parsed.badLines,
        allowedPhonePrefixes,
        onlyOrganizationId: organizationId,
        allowCrossOrganization: args['allow-cross-org'] === 'yes',
      });
      if (apply) {
        await execute(client, planned, state, {
          nowMs: now(),
          graceDays,
          nextId: () => idGen.nextId(),
        });
      }
      printPlan(planned, state.organizationNames, log);
      return planned;
    });

    const summary = summarizePlan(plan);
    log('');
    log(apply ? 'WRITTEN:' : 'DRY RUN, nothing was written. This would be done:');
    log(`  accounts created:        ${String(summary.accountsToCreate)}`);
    log(`  roles created:           ${String(summary.membershipsToCreate)}`);
    log(`  existing roles marked:   ${String(summary.membershipsToUpdate)}`);
    log(`  already linked:          ${String(summary.alreadyLinked)}`);
    log(`  waiting for a phone:     ${String(summary.waitingForPhone)}`);
    log(`  switched-off users:      ${String(summary.inactive)}`);
    log(`  conflicts (not linked):  ${String(summary.conflicts)}`);
    if (!apply) log('Run again with --apply yes to write it.');
    if (apply) await audit('accounts.migrate.link', { ...summary });
    return plan;
  }

  if (command === 'rollback' || command === 'resume') {
    if (organizationId === null) throw new Error(`${command} needs --org ID (one organization)`);
    const from = command === 'rollback' ? 'active' : 'suspended';
    const to = command === 'rollback' ? 'suspended' : 'active';
    const changed = await inTransaction(deps.pool, apply, async (client) => {
      const res = await client.query<{ id: string; kind: string; phone: string }>(
        `SELECT m.id::text, m.kind, a.phone
           FROM account_memberships m JOIN accounts a ON a.id = m.account_id
          WHERE m.organization_id = $1 AND m.status = $2
            AND (m.legacy_cloud_user_id IS NOT NULL OR m.legacy_hub_user_id IS NOT NULL)
          ORDER BY m.created_at_ms, m.id`,
        [organizationId, from],
      );
      for (const row of res.rows) {
        log(`${row.kind}\t${maskPhone(row.phone)}\t${from} -> ${to}`);
      }
      if (apply && res.rows.length > 0) {
        const ids = res.rows.map((r) => r.id);
        await client.query(
          `UPDATE account_memberships SET status = $2, updated_at_ms = $3 WHERE id = ANY($1::uuid[])`,
          [ids, to, now()],
        );
        if (command === 'rollback') {
          // A session that is acting in a switched-off role goes back to the role chooser.
          await client.query(
            `UPDATE account_sessions SET active_membership_id = NULL, updated_at_ms = $2
              WHERE active_membership_id = ANY($1::uuid[])`,
            [ids, now()],
          );
        }
      }
      return res.rows.length;
    });
    log(
      apply
        ? `${String(changed)} migrated roles are now ${to}`
        : `DRY RUN: ${String(changed)} migrated roles would become ${to}. Run again with --apply yes.`,
    );
    if (apply) await audit(`accounts.migrate.${command}`, { roles: changed });
    return null;
  }

  throw new Error(`Unknown command "${command}" (template | link | rollback | resume)`);
}

/**
 * The command must see every organization. A role that row-level security applies to would see
 * none of them and report "nothing to migrate", which is worse than failing.
 */
async function assertSeesEveryOrganization(pool: Pool): Promise<void> {
  const res = await pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
    'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
  );
  const row = res.rows[0];
  if (!row || !(row.rolsuper || row.rolbypassrls)) {
    throw new Error(
      `accounts:migrate must connect with DATABASE_ADMIN_URL: role "${row?.rolname ?? 'unknown'}" cannot see every organization`,
    );
  }
}

/** A dry run is a READ ONLY transaction: the database itself refuses any write. */
async function inTransaction<T>(
  pool: Pool,
  write: boolean,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(write ? 'BEGIN' : 'BEGIN READ ONLY');
    // Two operators running it at once must not both decide "this account does not exist yet".
    if (write) await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [LOCK_KEY]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

interface LoadedState {
  readonly users: LegacyUser[];
  readonly accounts: ExistingAccount[];
  readonly memberships: ExistingMembership[];
  readonly organizationNames: Map<string, string>;
}

async function loadState(
  client: PoolClient,
  phoneRows: readonly PhoneListRow[],
): Promise<LoadedState> {
  const organizations = await client.query<{ id: string; name: string }>(
    'SELECT id::text, name FROM cloud_organizations',
  );
  const cabinet = await client.query<{
    id: string;
    organization_id: string;
    username: string;
    role: string;
    status: string;
    hub_user_id: string | null;
    login: string | null;
  }>(
    `SELECT u.id::text, u.organization_id::text, u.username, u.role, u.status, u.hub_user_id, i.login
       FROM cloud_users u
       LEFT JOIN cloud_login_identities i
         ON i.org_id = u.organization_id::text AND i.user_id = u.id::text
      ORDER BY u.organization_id, u.created_at_ms, u.id`,
  );
  const kassa = await client.query<{
    id: string;
    organization_id: string;
    username: string;
    full_name: string;
    role: string;
    is_active: boolean;
    deleted: boolean;
  }>(
    `SELECT id::text, organization_id::text, username, full_name, role, is_active,
            deleted_at_ms IS NOT NULL AS deleted
       FROM users
      ORDER BY organization_id, created_at_ms, id`,
  );
  const memberships = await client.query<{
    id: string;
    account_id: string;
    kind: string;
    status: string;
    organization_id: string;
    branch_id: string | null;
    region_id: string | null;
    legacy_cloud_user_id: string | null;
    legacy_hub_user_id: string | null;
  }>(
    `SELECT id::text, account_id::text, kind, status, organization_id::text, branch_id::text,
            region_id::text, legacy_cloud_user_id, legacy_hub_user_id
       FROM account_memberships
      WHERE organization_id IS NOT NULL`,
  );
  // Only the accounts that matter here: the phones in the list and the already migrated people.
  const phones = phoneRows.map((r) => r.phone.replace(/[\s()\-.]/g, ''));
  const accounts = await client.query<{ id: string; phone: string; status: string }>(
    `SELECT id::text, phone, status FROM accounts
      WHERE (phone = ANY($1::text[]) AND status <> 'archived')
         OR id IN (SELECT account_id FROM account_memberships WHERE organization_id IS NOT NULL)`,
    [phones],
  );

  return {
    organizationNames: new Map(organizations.rows.map((o) => [o.id, o.name])),
    users: [
      ...cabinet.rows.map((u): LegacyUser => ({
        source: 'cabinet',
        organizationId: u.organization_id,
        userId: u.id,
        username: u.username,
        login: u.login,
        role: u.role,
        active: u.status === 'active',
        hubUserId: u.hub_user_id,
        fullName: null,
      })),
      ...kassa.rows.map((u): LegacyUser => ({
        source: 'kassa',
        organizationId: u.organization_id,
        userId: u.id,
        username: u.username,
        login: null,
        role: u.role,
        active: u.is_active && !u.deleted,
        hubUserId: null,
        fullName: u.full_name,
      })),
    ],
    memberships: memberships.rows.map((m) => ({
      id: m.id,
      accountId: m.account_id,
      kind: m.kind,
      status: m.status,
      organizationId: m.organization_id,
      branchId: m.branch_id,
      regionId: m.region_id,
      legacyCloudUserId: m.legacy_cloud_user_id,
      legacyHubUserId: m.legacy_hub_user_id,
    })),
    accounts: accounts.rows.map((a) => ({
      id: a.id,
      phone: a.phone,
      status: a.status === 'blocked' ? 'blocked' : a.status === 'archived' ? 'archived' : 'active',
    })),
  };
}

async function execute(
  client: PoolClient,
  plan: MigrationPlan,
  state: LoadedState,
  ctx: { readonly nowMs: UnixMs; readonly graceDays: number; readonly nextId: () => UuidV7 },
): Promise<void> {
  const accountIdByPhone = new Map(
    state.accounts.filter((a) => a.status !== 'archived').map((a) => [a.phone, a.id]),
  );
  const graceUntilMs = BigInt(ctx.nowMs) + BigInt(ctx.graceDays) * DAY_MS;
  for (const action of plan.actions) {
    if (action.type === 'create_account') {
      // The same three rows a first sign-in writes: the account, its customer role, the number.
      const accountId = ctx.nextId();
      await client.query(
        `INSERT INTO accounts (id, created_at_ms, updated_at_ms, phone, display_name)
         VALUES ($1, $2, $2, $3, $4)`,
        [accountId, ctx.nowMs, action.phone, action.displayName?.slice(0, 120) ?? null],
      );
      await client.query(
        `INSERT INTO account_memberships (id, created_at_ms, updated_at_ms, account_id, kind)
         VALUES ($1, $2, $2, $3, 'customer')`,
        [ctx.nextId(), ctx.nowMs, accountId],
      );
      await client.query(
        `INSERT INTO account_phone_history (id, created_at_ms, updated_at_ms, account_id, phone, from_ms)
         VALUES ($1, $2, $2, $3, $4, $2)`,
        [ctx.nextId(), ctx.nowMs, accountId, action.phone],
      );
      accountIdByPhone.set(action.phone, accountId);
    } else if (action.type === 'create_membership') {
      const accountId = accountIdByPhone.get(action.phone);
      if (!accountId) throw new Error('Internal error: a role was planned before its account');
      // Owners get time to set up the second factor instead of being locked out on day one.
      const needsSecondFactor = SECOND_FACTOR_MEMBERSHIP_KINDS.includes(action.kind);
      await client.query(
        `INSERT INTO account_memberships
           (id, created_at_ms, updated_at_ms, account_id, kind, organization_id,
            legacy_cloud_user_id, legacy_hub_user_id, second_factor_grace_until_ms)
         VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8)`,
        [
          ctx.nextId(),
          ctx.nowMs,
          accountId,
          action.kind,
          action.organizationId,
          action.legacyCloudUserId,
          action.legacyHubUserId,
          needsSecondFactor ? graceUntilMs : null,
        ],
      );
    } else {
      await client.query(
        `UPDATE account_memberships
            SET legacy_cloud_user_id = coalesce(legacy_cloud_user_id, $2),
                legacy_hub_user_id = coalesce(legacy_hub_user_id, $3),
                updated_at_ms = $4
          WHERE id = $1`,
        [action.membershipId, action.legacyCloudUserId, action.legacyHubUserId, ctx.nowMs],
      );
    }
  }
}

function printPlan(
  plan: MigrationPlan,
  organizationNames: ReadonlyMap<string, string>,
  log: (line: string) => void,
): void {
  const organizations = [...new Set(plan.outcomes.map((o) => o.organizationId))];
  for (const organizationId of organizations) {
    log(`== ${organizationNames.get(organizationId) ?? ''} (${organizationId})`);
    for (const o of plan.outcomes.filter((x) => x.organizationId === organizationId)) {
      log(
        `  ${o.result}\t${o.subject}\t${o.kind ?? '-'}\t${o.phone ? maskPhone(o.phone) : '-'}\t${o.detail}`,
      );
    }
  }
  if (plan.conflicts.length > 0) {
    log('');
    log('CONFLICTS (a person decides these; nothing was linked for them):');
    for (const c of plan.conflicts) {
      log(`  ${c.code}\t${c.organizationId ?? '-'}\t${c.subject}\t${c.detail}`);
    }
  }
}

function parseArgs(argv: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a?.startsWith('--') && v !== undefined) {
      out[a.slice(2)] = v;
      i += 1;
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const connectionString = process.env.DATABASE_ADMIN_URL;
  if (!connectionString) {
    console.error('accounts:migrate needs DATABASE_ADMIN_URL');
    process.exit(1);
  }
  const conn = createCloudPgPool({ connectionString });
  runMigrateAccountsCommand(process.argv[2] ?? '', parseArgs(process.argv.slice(3)), {
    pool: conn.pool,
  })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    })
    .finally(() => {
      void conn.close();
    });
}
