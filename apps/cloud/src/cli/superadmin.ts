import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { PlatformStore, assertPlatformRole, createCloudPgPool } from '@mezon/db-cloud';
import { MonotonicUuidV7Generator, type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import * as argon2 from '@node-rs/argon2';
import { encryptTotpSecret, generateTotpSecret, totpProvisioningUri } from '../platform/totp.js';

/**
 * Platform superadmin accounts from the server's command line. The first one can only be made
 * here; after that the panel's staff screen does the same (with a fresh code and a journal entry),
 * and this stays the way back in when nobody can sign in:
 *   superadmin create  --login <login> [--name <display name>]
 *   superadmin reset   --login <login>          new password and new authenticator secret
 *   superadmin disable --login <login>          ends every open session
 *   superadmin enable  --login <login>
 *   superadmin list
 * The password is generated here and printed once, together with the authenticator (TOTP) secret.
 * Needs PLATFORM_DATABASE_URL and PLATFORM_JWT_SECRET (the cloud container has both).
 */
export async function runSuperadminCommand(
  command: string,
  args: Record<string, string>,
  deps: {
    readonly pool: ReturnType<typeof createCloudPgPool>['pool'];
    readonly platformSecret: string;
    readonly nowMs?: UnixMs;
    readonly log?: (line: string) => void;
    /** Tests only: a fixed password / secret instead of random ones. */
    readonly generatePassword?: () => string;
    readonly generateSecret?: () => string;
  },
): Promise<void> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const nowMs = deps.nowMs ?? unixMsFromBigInt(BigInt(Date.now()));
  const idGen = new MonotonicUuidV7Generator({
    clock: { now: () => unixMsFromBigInt(BigInt(Date.now())) },
    random: { nextBytes: (n: number) => randomBytes(n) },
  });
  const store = new PlatformStore(deps.pool, idGen);
  const auditCli = (action: string, login: string) =>
    store.appendAudit({
      adminId: null,
      adminLogin: 'cli',
      action,
      outcome: 'ok',
      targetType: 'platform_admin',
      targetId: login,
      ip: 'cli',
      userAgent: 'superadmin-cli',
      nowMs,
    });

  if (command === 'list') {
    const admins = await store.listAdmins();
    if (admins.length === 0) log('no superadmins');
    for (const a of admins) {
      const last =
        a.lastLoginAtMs === null ? 'never' : new Date(Number(a.lastLoginAtMs)).toISOString();
      log(`${a.login}\t${a.status}\t${a.role}\t${a.displayName}\tlast sign-in: ${last}`);
    }
    return;
  }

  const login = (args.login ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._@+-]{2,99}$/.test(login)) {
    throw new Error('--login is required (3-100 chars: letters, digits, . _ @ + -)');
  }

  if (command === 'create' || command === 'reset') {
    const existing = await store.findAdminByLogin(login);
    if (command === 'create' && existing) {
      throw new Error(
        `superadmin "${login}" already exists (use: superadmin reset --login ${login})`,
      );
    }
    if (command === 'reset' && !existing) {
      throw new Error(`superadmin "${login}" does not exist`);
    }
    const password = (deps.generatePassword ?? (() => randomBytes(18).toString('base64url')))();
    const secret = (deps.generateSecret ?? generateTotpSecret)();
    await store.upsertAdmin({
      login,
      displayName: args.name?.trim() || existing?.displayName || login,
      passwordHash: await argon2.hash(password),
      totpSecretEnc: encryptTotpSecret(secret, deps.platformSecret),
      nowMs,
    });
    await auditCli(command === 'create' ? 'platform_admin.create' : 'platform_admin.reset', login);
    log(`superadmin "${login}" ${command === 'create' ? 'created' : 'credentials replaced'}.`);
    log('Shown ONCE. Save both in a password manager now:');
    log(`  password            : ${password}`);
    log(`  authenticator secret: ${secret}`);
    log(
      `  authenticator link  : ${totpProvisioningUri({ secretBase32: secret, login, issuer: 'Guzar Platform' })}`,
    );
    log('Add the secret to an authenticator app (Google Authenticator, Aegis, 1Password).');
    return;
  }

  if (command === 'disable' || command === 'enable') {
    const ok = await store.setAdminStatus(
      login,
      command === 'disable' ? 'disabled' : 'active',
      nowMs,
    );
    if (!ok) throw new Error(`superadmin "${login}" does not exist`);
    await auditCli(`platform_admin.${command}`, login);
    log(`superadmin "${login}" ${command}d.`);
    return;
  }

  throw new Error(`Unknown command "${command}" (create | reset | disable | enable | list)`);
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
  const url = process.env.PLATFORM_DATABASE_URL;
  const secret = process.env.PLATFORM_JWT_SECRET;
  if (!url || !secret || secret.length < 32) {
    console.error('superadmin requires PLATFORM_DATABASE_URL and PLATFORM_JWT_SECRET (32+ chars)');
    process.exit(1);
  }
  const conn = createCloudPgPool({ connectionString: url });
  assertPlatformRole(conn.pool)
    .then(() =>
      runSuperadminCommand(process.argv[2] ?? '', parseArgs(process.argv.slice(3)), {
        pool: conn.pool,
        platformSecret: secret,
      }),
    )
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    })
    .finally(() => {
      void conn.close();
    });
}
