import { type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgAccountContext } from './connection.js';

export interface AccountDeletionRequestRow {
  readonly id: UuidV7;
  readonly accountId: UuidV7;
  readonly requestedAtMs: bigint;
  readonly executeAfterMs: bigint;
  readonly source: string;
  readonly cancelledAtMs: bigint | null;
  readonly executedAtMs: bigint | null;
}

/** Everything the platform core itself holds about one person, for the export file. */
export interface AccountPersonalData {
  readonly account: {
    readonly id: string;
    readonly phone: string;
    readonly displayName: string | null;
    readonly locale: string;
    readonly status: string;
    readonly createdAtMs: bigint;
    readonly lastLoginAtMs: bigint | null;
  };
  readonly phoneHistory: readonly {
    readonly phone: string;
    readonly fromMs: bigint;
    readonly toMs: bigint | null;
  }[];
  readonly memberships: readonly {
    readonly kind: string;
    readonly status: string;
    readonly organizationId: string | null;
    readonly createdAtMs: bigint;
  }[];
  /** No token, token hash or address of the network: only what the person would recognise. */
  readonly sessions: readonly {
    readonly platform: string;
    readonly deviceName: string | null;
    readonly createdAtMs: bigint;
    readonly lastSeenAtMs: bigint;
    readonly revokedAtMs: bigint | null;
  }[];
  readonly deletionRequests: readonly AccountDeletionRequestRow[];
}

interface RequestSqlRow {
  id: string;
  account_id: string;
  requested_at_ms: bigint;
  execute_after_ms: bigint;
  source: string;
  cancelled_at_ms: bigint | null;
  executed_at_ms: bigint | null;
}

const REQUEST_COLUMNS = `id::text, account_id::text, requested_at_ms, execute_after_ms, source,
  cancelled_at_ms, executed_at_ms`;

function mapRequest(r: RequestSqlRow): AccountDeletionRequestRow {
  return {
    id: parseUuidV7(r.id),
    accountId: parseUuidV7(r.account_id),
    requestedAtMs: BigInt(r.requested_at_ms),
    executeAfterMs: BigInt(r.execute_after_ms),
    source: r.source,
    cancelledAtMs: r.cancelled_at_ms === null ? null : BigInt(r.cancelled_at_ms),
    executedAtMs: r.executed_at_ms === null ? null : BigInt(r.executed_at_ms),
  };
}

function isUniqueViolation(err: unknown): boolean {
  const e = (err as { code?: unknown; cause?: { code?: unknown } } | null) ?? {};
  return e.code === '23505' || e.cause?.code === '23505';
}

/**
 * Account deletion and personal-data export (specification 12.15). Every method works inside one
 * account's context, so a bug here cannot reach another person's rows; only `listDue` looks across
 * accounts, through a SECURITY DEFINER function that returns ids and nothing else.
 */
export class AccountDeletionStore {
  constructor(private readonly pool: pg.Pool) {}

  /** The request that is neither withdrawn nor carried out, if there is one. */
  async getOpenRequest(accountId: UuidV7): Promise<AccountDeletionRequestRow | null> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const res = await client.query<RequestSqlRow>(
        `SELECT ${REQUEST_COLUMNS} FROM account_deletion_requests
          WHERE account_id = $1 AND cancelled_at_ms IS NULL AND executed_at_ms IS NULL`,
        [accountId],
      );
      return res.rows[0] ? mapRequest(res.rows[0]) : null;
    });
  }

  /**
   * Opens a request and closes every session, in one transaction. Returns null when the account
   * already has an open request (the caller then reads that one).
   */
  async createRequest(params: {
    readonly id: UuidV7;
    readonly accountId: UuidV7;
    readonly executeAfterMs: UnixMs;
    readonly source: string;
    readonly nowMs: UnixMs;
  }): Promise<AccountDeletionRequestRow | null> {
    try {
      return await withPgAccountContext(this.pool, params.accountId, async (_tx, client) => {
        const res = await client.query<RequestSqlRow>(
          `INSERT INTO account_deletion_requests
             (id, created_at_ms, updated_at_ms, account_id, requested_at_ms, execute_after_ms, source)
           VALUES ($1, $2, $2, $3, $2, $4, $5)
           RETURNING ${REQUEST_COLUMNS}`,
          [params.id, params.nowMs, params.accountId, params.executeAfterMs, params.source],
        );
        await client.query(
          `UPDATE account_sessions SET revoked_at_ms = $2, updated_at_ms = $2
            WHERE account_id = $1 AND revoked_at_ms IS NULL`,
          [params.accountId, params.nowMs],
        );
        const row = res.rows[0];
        return row ? mapRequest(row) : null;
      });
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  /** Withdraws the open request. False when there is none (already withdrawn or carried out). */
  async cancelOpenRequest(accountId: UuidV7, nowMs: UnixMs): Promise<boolean> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const res = await client.query(
        `UPDATE account_deletion_requests SET cancelled_at_ms = $2, updated_at_ms = $2
          WHERE account_id = $1 AND cancelled_at_ms IS NULL AND executed_at_ms IS NULL`,
        [accountId, nowMs],
      );
      return res.rowCount === 1;
    });
  }

  /** Accounts whose waiting time is over. Ids only: the job then works account by account. */
  async listDue(nowMs: UnixMs, limit: number): Promise<UuidV7[]> {
    const res = await this.pool.query<{ account_id: string }>(
      `SELECT account_id FROM identity_due_account_deletions($1, $2)`,
      [nowMs, Math.min(Math.max(limit, 1), 500)],
    );
    return res.rows.map((r) => parseUuidV7(r.account_id));
  }

  /**
   * Erases what identifies the person and keeps the rows other records point at: the account row
   * stays (archived, with a number that belongs to nobody), so an order or a payment that names
   * this account id still has something to name. One transaction; it re-checks that the request
   * is still open and due, so a withdrawal that came a moment earlier wins. Returns the phone that
   * was erased (the caller removes one-time codes sent to it), or null when nothing was done.
   */
  async eraseAccount(params: {
    readonly accountId: UuidV7;
    /** `+999…`: a number in a country code nobody has, unique enough to tell rows apart. */
    readonly placeholderPhone: string;
    readonly nowMs: UnixMs;
  }): Promise<{ readonly erasedPhone: string } | null> {
    const { accountId, placeholderPhone, nowMs } = params;
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const due = await client.query<{ id: string }>(
        `SELECT id::text FROM account_deletion_requests
          WHERE account_id = $1 AND cancelled_at_ms IS NULL AND executed_at_ms IS NULL
            AND execute_after_ms <= $2
          FOR UPDATE`,
        [accountId, nowMs],
      );
      const request = due.rows[0];
      if (!request) return null;
      const account = await client.query<{ phone: string }>(
        `SELECT phone FROM accounts WHERE id = $1 FOR UPDATE`,
        [accountId],
      );
      const erasedPhone = account.rows[0]?.phone;
      if (erasedPhone === undefined) return null;

      await client.query(
        `UPDATE accounts
            SET status = 'archived', phone = $2, display_name = NULL, block_reason = NULL,
                blocked_until_ms = NULL, updated_at_ms = $3
          WHERE id = $1`,
        [accountId, placeholderPhone, nowMs],
      );
      await client.query(
        `UPDATE account_phone_history
            SET phone = $2, to_ms = coalesce(to_ms, $3), updated_at_ms = $3
          WHERE account_id = $1`,
        [accountId, placeholderPhone, nowMs],
      );
      await client.query(
        `UPDATE account_sessions
            SET revoked_at_ms = coalesce(revoked_at_ms, $2), device_name = NULL, ip = '-',
                user_agent = '-', updated_at_ms = $2
          WHERE account_id = $1`,
        [accountId, nowMs],
      );
      await client.query(
        `UPDATE account_second_factors
            SET secret_enc = '', recovery_hashes_json = '[]', confirmed_at_ms = NULL,
                updated_at_ms = $2
          WHERE account_id = $1`,
        [accountId, nowMs],
      );
      await client.query(
        `UPDATE account_memberships SET status = 'blocked', updated_at_ms = $2
          WHERE account_id = $1`,
        [accountId, nowMs],
      );
      await client.query(
        `UPDATE account_deletion_requests SET executed_at_ms = $2, updated_at_ms = $2
          WHERE id = $1`,
        [request.id, nowMs],
      );
      return { erasedPhone };
    });
  }

  /** One-time codes are kept by phone, before any account exists, so they go separately. */
  async deleteLoginCodesForPhone(phone: string): Promise<void> {
    await this.pool.query(`DELETE FROM account_login_codes WHERE phone = $1`, [phone]);
  }

  async readPersonalData(accountId: UuidV7): Promise<AccountPersonalData | null> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const account = await client.query<{
        id: string;
        phone: string;
        display_name: string | null;
        locale: string;
        status: string;
        created_at_ms: bigint;
        last_login_at_ms: bigint | null;
      }>(
        `SELECT id::text, phone, display_name, locale, status, created_at_ms, last_login_at_ms
           FROM accounts WHERE id = $1`,
        [accountId],
      );
      const a = account.rows[0];
      if (!a) return null;
      const history = await client.query<{ phone: string; from_ms: bigint; to_ms: bigint | null }>(
        `SELECT phone, from_ms, to_ms FROM account_phone_history
          WHERE account_id = $1 ORDER BY from_ms, id`,
        [accountId],
      );
      const memberships = await client.query<{
        kind: string;
        status: string;
        organization_id: string | null;
        created_at_ms: bigint;
      }>(
        `SELECT kind, status, organization_id::text, created_at_ms FROM account_memberships
          WHERE account_id = $1 ORDER BY created_at_ms, id`,
        [accountId],
      );
      const sessions = await client.query<{
        platform: string;
        device_name: string | null;
        created_at_ms: bigint;
        last_seen_at_ms: bigint;
        revoked_at_ms: bigint | null;
      }>(
        `SELECT platform, device_name, created_at_ms, last_seen_at_ms, revoked_at_ms
           FROM account_sessions WHERE account_id = $1 ORDER BY created_at_ms, id`,
        [accountId],
      );
      const requests = await client.query<RequestSqlRow>(
        `SELECT ${REQUEST_COLUMNS} FROM account_deletion_requests
          WHERE account_id = $1 ORDER BY requested_at_ms, id`,
        [accountId],
      );
      return {
        account: {
          id: a.id,
          phone: a.phone,
          displayName: a.display_name,
          locale: a.locale,
          status: a.status,
          createdAtMs: BigInt(a.created_at_ms),
          lastLoginAtMs: a.last_login_at_ms === null ? null : BigInt(a.last_login_at_ms),
        },
        phoneHistory: history.rows.map((h) => ({
          phone: h.phone,
          fromMs: BigInt(h.from_ms),
          toMs: h.to_ms === null ? null : BigInt(h.to_ms),
        })),
        memberships: memberships.rows.map((m) => ({
          kind: m.kind,
          status: m.status,
          organizationId: m.organization_id,
          createdAtMs: BigInt(m.created_at_ms),
        })),
        sessions: sessions.rows.map((s) => ({
          platform: s.platform,
          deviceName: s.device_name,
          createdAtMs: BigInt(s.created_at_ms),
          lastSeenAtMs: BigInt(s.last_seen_at_ms),
          revokedAtMs: s.revoked_at_ms === null ? null : BigInt(s.revoked_at_ms),
        })),
        deletionRequests: requests.rows.map(mapRequest),
      };
    });
  }
}
