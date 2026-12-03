import {
  PG_APP_ROLE_NAME,
  PG_PLATFORM_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  syncPgRolePassword,
} from '@mezon/db-cloud';

/**
 * Applies the migrations, then makes the application roles' passwords equal to the ones in the
 * environment. This runs on every deploy (`docker compose up`), so `.env` is the single source of
 * truth: change a password there and the database follows by itself, no manual SQL.
 */
export async function runCloudMigrations(
  adminUrl?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const url = adminUrl ?? env.DATABASE_ADMIN_URL;
  if (!url) {
    throw new Error('DATABASE_ADMIN_URL environment variable is required to run migrations');
  }

  console.log('[db:migrate] Connecting with DATABASE_ADMIN_URL...');
  const conn = createCloudPgPool({ connectionString: url });
  try {
    console.log('[db:migrate] Applying PostgreSQL migrations...');
    await migrateCloudDatabase(conn.db);
    console.log('[db:migrate] Migrations completed successfully.');

    const roles: ReadonlyArray<readonly [string, string | undefined]> = [
      [PG_APP_ROLE_NAME, env.MEZON_APP_DB_PASSWORD],
      [PG_PLATFORM_ROLE_NAME, env.MEZON_PLATFORM_DB_PASSWORD],
    ];
    for (const [role, password] of roles) {
      if (!password) continue; // not configured here: the role is left exactly as it is
      const synced = await syncPgRolePassword(conn.pool, role, password);
      console.log(
        synced
          ? `[db:migrate] Role "${role}": password matches the environment.`
          : `[db:migrate] Role "${role}" does not exist; skipped.`,
      );
    }
  } finally {
    await conn.close();
  }
}

if (process.argv[1]?.endsWith('migrate.ts') || process.argv[1]?.endsWith('migrate.js')) {
  runCloudMigrations().catch((err) => {
    console.error('[db:migrate] Migration failed:', err);
    process.exit(1);
  });
}
