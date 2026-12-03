import type pg from 'pg';

const PG_IDENTIFIER_REGEX = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Makes an existing application role's password equal to the one in the environment (`.env`), and
 * makes sure it can log in. Run by the migration step on every deploy, so a password changed in
 * `.env` reaches the database by itself and the two can never drift apart.
 *
 * Only ordinary roles are touched: a superuser / BYPASSRLS / CREATEROLE role is refused. The
 * password travels as a bind parameter into a transaction-local setting (statement logging is
 * suppressed for the transaction when the connected role is allowed to do that), never inside SQL
 * text. Returns false when the role does not exist.
 */
export async function syncPgRolePassword(
  pool: pg.Pool,
  roleName: string,
  password: string,
): Promise<boolean> {
  if (!PG_IDENTIFIER_REGEX.test(roleName)) {
    throw new RangeError(`Invalid PostgreSQL role identifier: "${roleName}"`);
  }
  if (password.length === 0) {
    throw new Error(`Empty password for PostgreSQL role "${roleName}"`);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const role = await client.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreaterole: boolean;
    }>('SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = $1', [roleName]);
    const row = role.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return false;
    }
    if (row.rolsuper || row.rolbypassrls || row.rolcreaterole) {
      throw new Error(`Refusing to change the password of privileged role "${roleName}"`);
    }
    await client.query(`
      DO $$
      BEGIN
        BEGIN
          SET LOCAL log_statement = 'none';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
        BEGIN
          SET LOCAL log_min_duration_statement = -1;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
      END
      $$;
    `);
    await client.query(
      "SELECT set_config('mezon.sync_role', $1, true), set_config('mezon.sync_pwd', $2, true)",
      [roleName, password],
    );
    await client.query(`
      DO $$
      BEGIN
        EXECUTE format(
          'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD %L',
          current_setting('mezon.sync_role', true),
          current_setting('mezon.sync_pwd', true)
        );
      END
      $$;
    `);
    await client.query('COMMIT');
    return true;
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
