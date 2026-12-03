import { type UuidV7, parseUuidV7 } from '@mezon/domain';
import type pg from 'pg';

export interface IdentityAccountLookup {
  readonly accountId: UuidV7;
  readonly status: 'active' | 'blocked';
}

/** Pre-auth: which account owns this phone (archived accounts do not count). */
export async function findAccountByPhone(
  pool: pg.Pool,
  phone: string,
): Promise<IdentityAccountLookup | null> {
  const res = await pool.query<{ account_id: string; account_status: string }>(
    `SELECT account_id, account_status FROM identity_find_account_by_phone($1) LIMIT 1`,
    [phone],
  );
  const row = res.rows[0];
  if (!row) {
    return null;
  }
  return {
    accountId: parseUuidV7(row.account_id),
    status: row.account_status === 'blocked' ? 'blocked' : 'active',
  };
}

export interface IdentitySessionLookup {
  readonly sessionId: UuidV7;
  readonly accountId: UuidV7;
  /** `previous` = the secret that was already rotated out: treat as theft and revoke. */
  readonly matched: 'current' | 'previous';
}

/** Pre-auth: which session a refresh secret (by its hash) belongs to. */
export async function findSessionByTokenHash(
  pool: pg.Pool,
  tokenHash: string,
): Promise<IdentitySessionLookup | null> {
  const res = await pool.query<{ session_id: string; account_id: string; matched: string }>(
    `SELECT session_id, account_id, matched FROM identity_find_session($1) ORDER BY matched LIMIT 1`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row) {
    return null;
  }
  return {
    sessionId: parseUuidV7(row.session_id),
    accountId: parseUuidV7(row.account_id),
    matched: row.matched === 'current' ? 'current' : 'previous',
  };
}
