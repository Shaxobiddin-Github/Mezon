import { type UuidV7, parseUuidV7 } from '@mezon/domain';
import { type NodePgDatabase, drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PG_TENANT_SETTING_KEY } from './rls.js';

const PG_INT8_OID = pg.types.builtins.INT8;

export type PgValueParser = (value: string) => unknown;

export function getGlobalPgTypeParser(id: number, format?: 'text' | 'binary'): PgValueParser {
  // @types/pg references untyped transitive pg-types under pnpm strict isolation.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return
  return pg.types.getTypeParser(id, format);
}

/**
 * Per-pool type parser configuration decoding PostgreSQL `int8` (`bigint`) directly to JS `bigint`.
 * Never mutates global `pg.types.setTypeParser`.
 */
export function createCloudPgTypesConfig(fallback?: pg.CustomTypesConfig): pg.CustomTypesConfig {
  return {
    getTypeParser(id, format) {
      if (id === PG_INT8_OID && (format === undefined || String(format) === 'text')) {
        return (value: string) => BigInt(value);
      }
      if (fallback) {
        // @types/pg getTypeParser returns an untyped pg-types TypeParser function.
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return
        return fallback.getTypeParser(id, format);
      }
      return getGlobalPgTypeParser(id, format);
    },
  };
}

interface QueryConfigWithOptionalTypes {
  readonly types?: pg.CustomTypesConfig;
}

function isCustomTypesConfig(value: unknown): value is pg.CustomTypesConfig {
  return (
    typeof value === 'object' &&
    value !== null &&
    'getTypeParser' in value &&
    typeof value.getTypeParser === 'function'
  );
}

/**
 * Wraps a `pg.Pool` or `pg.PoolClient` passed into `drizzle(...)` so that Drizzle's internal
 * `NodePgPreparedQuery` (`db.execute`, `db.select`, etc.) preserves our `INT8 -> BigInt` parser
 * instead of overwriting pool `types` with a query-level fallback to global `pg.types`.
 */
function wrapPgExecutorForDrizzle<T extends pg.Pool | pg.PoolClient>(executor: T): T {
  type AnyFn = (...args: unknown[]) => unknown;
  const boundQuery = (executor.query as AnyFn).bind(executor);
  const boundConnect =
    executor instanceof pg.Pool
      ? (executor.connect as (...args: unknown[]) => Promise<pg.PoolClient>).bind(executor)
      : undefined;

  return new Proxy(executor, {
    get(target, prop) {
      if (prop === 'query') {
        return (configOrText: unknown, ...rest: unknown[]): unknown => {
          if (
            typeof configOrText === 'object' &&
            configOrText !== null &&
            'types' in configOrText
          ) {
            const cfg = configOrText as QueryConfigWithOptionalTypes;
            if (isCustomTypesConfig(cfg.types)) {
              return boundQuery(
                {
                  ...cfg,
                  types: createCloudPgTypesConfig(cfg.types),
                },
                ...rest,
              );
            }
          }
          return boundQuery(configOrText, ...rest);
        };
      }
      if (prop === 'connect' && boundConnect) {
        return (...args: unknown[]): unknown => {
          if (args.length > 0 && typeof args[0] === 'function') {
            return (target as pg.Pool & { connect: AnyFn }).connect(...args);
          }
          return boundConnect(...args).then((client) => wrapPgExecutorForDrizzle(client));
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value === 'function') {
        return (value as AnyFn).bind(target);
      }
      return value;
    },
  });
}

export interface CloudPgConnection<
  TSchema extends Record<string, unknown> = Record<string, never>,
> {
  readonly pool: pg.Pool;
  readonly db: NodePgDatabase<TSchema>;
  close(): Promise<void>;
}

export function createCloudPgPool<TSchema extends Record<string, unknown> = Record<string, never>>(
  config: Omit<pg.PoolConfig, 'types'> & { readonly schema?: TSchema },
): CloudPgConnection<TSchema> {
  const { schema, ...poolConfig } = config;
  const pool = new pg.Pool({
    ...poolConfig,
    types: createCloudPgTypesConfig(),
  });
  const drizzlePool = wrapPgExecutorForDrizzle(pool);

  const db = schema ? drizzle(drizzlePool, { schema }) : drizzle<TSchema>(drizzlePool);

  return {
    pool,
    db,
    async close() {
      await pool.end();
    },
  };
}

/**
 * Startup self-check (S1 requirement): asserts that the database role currently connected to the pool
 * is neither a superuser nor has BYPASSRLS privilege.
 * Prevents cloud runtime from accidentally connecting with database owner/admin credentials
 * which would completely bypass Row Level Security.
 */
export async function assertNonSuperuserNonBypassRls(pool: pg.Pool): Promise<void> {
  const result = await pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
    `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(
      'Database startup security check failed: current_user role not found in pg_roles',
    );
  }
  if (row.rolsuper || row.rolbypassrls) {
    throw new Error(
      `Database startup security check failed: role "${row.rolname}" has rolsuper=${row.rolsuper}, rolbypassrls=${row.rolbypassrls}. ` +
        `Runtime pool must connect as non-superuser, non-bypassrls role (mezon_app) to enforce RLS.`,
    );
  }
}

/**
 * Runs a callback inside an explicit PostgreSQL transaction with transaction-local
 * `set_config('app.organization_id', $1, true)` so tenant context never leaks across
 * pooled connections after commit or rollback.
 */
export async function withPgTenantContext<
  TResult,
  TSchema extends Record<string, unknown> = Record<string, never>,
>(
  pool: pg.Pool,
  organizationId: UuidV7,
  fn: (db: NodePgDatabase<TSchema>, client: pg.PoolClient) => Promise<TResult>,
  schema?: TSchema,
): Promise<TResult> {
  const canonicalOrgId = parseUuidV7(organizationId);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config($1, $2, true)`, [PG_TENANT_SETTING_KEY, canonicalOrgId]);
    const drizzleClient = wrapPgExecutorForDrizzle(client);
    const txDb = schema
      ? drizzle<TSchema, pg.PoolClient>(drizzleClient, { schema })
      : drizzle<TSchema, pg.PoolClient>(drizzleClient);
    const result = await fn(txDb, client);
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

/** Transaction-local setting read by `mezon_current_account_id()`; the twin of the tenant key. */
export const PG_ACCOUNT_SETTING_KEY = 'app.account_id';

/**
 * Runs `fn` in one transaction that may see exactly one account: its `accounts` row, sessions,
 * second factor, phone history and memberships. Without this context `mezon_app` sees none of
 * them. The setting is transaction-local, so a pooled connection never leaks it to the next user.
 */
export async function withPgAccountContext<
  TResult,
  TSchema extends Record<string, unknown> = Record<string, never>,
>(
  pool: pg.Pool,
  accountId: UuidV7,
  fn: (db: NodePgDatabase<TSchema>, client: pg.PoolClient) => Promise<TResult>,
  schema?: TSchema,
): Promise<TResult> {
  const canonicalAccountId = parseUuidV7(accountId);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config($1, $2, true)`, [
      PG_ACCOUNT_SETTING_KEY,
      canonicalAccountId,
    ]);
    const drizzleClient = wrapPgExecutorForDrizzle(client);
    const txDb = schema
      ? drizzle<TSchema, pg.PoolClient>(drizzleClient, { schema })
      : drizzle<TSchema, pg.PoolClient>(drizzleClient);
    const result = await fn(txDb, client);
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
