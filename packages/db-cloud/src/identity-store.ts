import { type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import { and, eq, gte, isNull, lt, ne } from 'drizzle-orm';
import type pg from 'pg';
import { withPgAccountContext, withPgTenantContext } from './connection.js';
import {
  type IdentityAccountLookup,
  type IdentitySessionLookup,
  findAccountByPhone,
  findSessionByTokenHash,
} from './identity-context.js';
import {
  accountLoginCodes,
  accountMemberships,
  accountPhoneHistory,
  accountSessions,
  accounts,
} from './schema/identity-tables.js';
import { cloudOrganizations } from './schema/tables.js';

const schema = {
  accounts,
  accountPhoneHistory,
  accountLoginCodes,
  accountSessions,
  accountMemberships,
};

export type IdentityCodePurpose = 'login' | 'phone_change_old' | 'phone_change_new';
export type IdentityCodeChannel = 'sms' | 'telegram' | 'test';
export type IdentityPlatform = 'web' | 'android' | 'ios' | 'pos';
export type IdentityLocale = 'uz-Latn' | 'uz-Cyrl' | 'ru';
export type IdentityAccountStatus = 'active' | 'blocked' | 'archived';
export type IdentityMembershipKind =
  | 'customer'
  | 'org_owner'
  | 'branch_manager'
  | 'org_staff'
  | 'org_courier'
  | 'driver'
  | 'fleet_owner'
  | 'platform_staff';
export type IdentityMembershipStatus =
  'application' | 'in_review' | 'active' | 'suspended' | 'blocked';

export interface IdentityLoginCodeRow {
  readonly id: UuidV7;
  readonly phone: string;
  readonly purpose: IdentityCodePurpose;
  readonly codeHash: string;
  readonly channel: IdentityCodeChannel;
  readonly deviceId: string;
  readonly expiresAtMs: bigint;
  readonly failedAttempts: number;
  readonly consumedAtMs: bigint | null;
  readonly createdAtMs: bigint;
}

export interface IdentityAccountRow {
  readonly id: UuidV7;
  readonly phone: string;
  readonly displayName: string | null;
  readonly locale: IdentityLocale;
  readonly status: IdentityAccountStatus;
  readonly lastLoginAtMs: bigint | null;
  readonly createdAtMs: bigint;
}

export interface IdentityMembershipRow {
  readonly id: UuidV7;
  readonly kind: IdentityMembershipKind;
  readonly status: IdentityMembershipStatus;
  readonly organizationId: UuidV7 | null;
  readonly branchId: UuidV7 | null;
  readonly regionId: UuidV7 | null;
  readonly roleKeys: readonly string[];
  readonly lastUsedAtMs: bigint | null;
  readonly secondFactorGraceUntilMs: bigint | null;
}

export interface IdentitySessionRow {
  readonly id: UuidV7;
  readonly accountId: UuidV7;
  readonly platform: IdentityPlatform;
  readonly deviceId: string;
  readonly deviceName: string | null;
  readonly expiresAtMs: bigint;
  readonly lastSeenAtMs: bigint;
  readonly revokedAtMs: bigint | null;
  readonly activeMembershipId: UuidV7 | null;
  readonly secondFactorAtMs: bigint | null;
  readonly createdAtMs: bigint;
}

function parseRoleKeys(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown; cause?: { code?: unknown } } | null) ?? {};
  return code.code === '23505' || code.cause?.code === '23505';
}

/**
 * Data access for the unified account. Everything that touches one account runs inside
 * `withPgAccountContext`, so a bug here cannot reach another person's rows. One-time codes are
 * pre-auth and use the pool directly.
 */
export class IdentityStore {
  constructor(private readonly pool: pg.Pool) {}

  findAccountByPhone(phone: string): Promise<IdentityAccountLookup | null> {
    return findAccountByPhone(this.pool, phone);
  }

  findSessionByTokenHash(tokenHash: string): Promise<IdentitySessionLookup | null> {
    return findSessionByTokenHash(this.pool, tokenHash);
  }

  // ---- one-time codes ----

  async createLoginCode(params: {
    readonly id: UuidV7;
    readonly phone: string;
    readonly purpose: IdentityCodePurpose;
    readonly codeHash: string;
    readonly channel: IdentityCodeChannel;
    readonly deviceId: string;
    readonly ip: string;
    readonly expiresAtMs: UnixMs;
    readonly accountId: UuidV7 | null;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO account_login_codes
         (id, created_at_ms, updated_at_ms, phone, purpose, code_hash, channel, device_id, ip, expires_at_ms, account_id)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        params.id,
        params.nowMs,
        params.phone,
        params.purpose,
        params.codeHash,
        params.channel,
        params.deviceId,
        params.ip,
        params.expiresAtMs,
        params.accountId,
      ],
    );
  }

  /** How many codes were issued since `sinceMs`, and when the newest one was. No filter = all. */
  async loginCodeStats(params: {
    readonly sinceMs: UnixMs;
    readonly phone?: string;
    readonly deviceId?: string;
    readonly ip?: string;
  }): Promise<{ readonly count: number; readonly latestAtMs: bigint | null }> {
    const res = await this.pool.query<{ n: string; latest: string | null }>(
      `SELECT count(*)::text AS n, max(created_at_ms)::text AS latest
         FROM account_login_codes
        WHERE created_at_ms >= $1
          AND ($2::text IS NULL OR phone = $2)
          AND ($3::text IS NULL OR device_id = $3)
          AND ($4::text IS NULL OR ip = $4)`,
      [params.sinceMs, params.phone ?? null, params.deviceId ?? null, params.ip ?? null],
    );
    const row = res.rows[0];
    return {
      count: Number(row?.n ?? 0),
      latestAtMs: row?.latest ? BigInt(row.latest) : null,
    };
  }

  async getLoginCode(id: UuidV7): Promise<IdentityLoginCodeRow | null> {
    const res = await this.pool.query<{
      id: string;
      phone: string;
      purpose: IdentityCodePurpose;
      code_hash: string;
      channel: IdentityCodeChannel;
      device_id: string;
      expires_at_ms: string;
      failed_attempts: number;
      consumed_at_ms: string | null;
      created_at_ms: string;
    }>(
      `SELECT id::text, phone, purpose, code_hash, channel, device_id, expires_at_ms::text,
              failed_attempts, consumed_at_ms::text, created_at_ms::text
         FROM account_login_codes WHERE id = $1`,
      [id],
    );
    const row = res.rows[0];
    if (!row) {
      return null;
    }
    return {
      id: parseUuidV7(row.id),
      phone: row.phone,
      purpose: row.purpose,
      codeHash: row.code_hash,
      channel: row.channel,
      deviceId: row.device_id,
      expiresAtMs: BigInt(row.expires_at_ms),
      failedAttempts: row.failed_attempts,
      consumedAtMs: row.consumed_at_ms === null ? null : BigInt(row.consumed_at_ms),
      createdAtMs: BigInt(row.created_at_ms),
    };
  }

  /** Counts a wrong guess atomically and returns the new total. */
  async recordLoginCodeFailure(id: UuidV7, nowMs: UnixMs): Promise<number> {
    const res = await this.pool.query<{ failed_attempts: number }>(
      `UPDATE account_login_codes
          SET failed_attempts = failed_attempts + 1, updated_at_ms = $2
        WHERE id = $1
        RETURNING failed_attempts`,
      [id, nowMs],
    );
    return res.rows[0]?.failed_attempts ?? 0;
  }

  /** Marks the code used. False when another request used it first (a code works once). */
  async consumeLoginCode(id: UuidV7, nowMs: UnixMs): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE account_login_codes
          SET consumed_at_ms = $2, updated_at_ms = $2
        WHERE id = $1 AND consumed_at_ms IS NULL`,
      [id, nowMs],
    );
    return res.rowCount === 1;
  }

  async purgeLoginCodes(createdBeforeMs: UnixMs): Promise<number> {
    const res = await this.pool.query(`DELETE FROM account_login_codes WHERE created_at_ms < $1`, [
      createdBeforeMs,
    ]);
    return res.rowCount ?? 0;
  }

  // ---- accounts ----

  /**
   * Creates the account with its customer role and first phone-history row. Returns false when
   * the phone was taken by a concurrent sign-in; the caller then looks the account up again.
   */
  async createAccountWithCustomer(params: {
    readonly accountId: UuidV7;
    readonly membershipId: UuidV7;
    readonly phoneHistoryId: UuidV7;
    readonly phone: string;
    readonly locale: IdentityLocale;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    const common = { createdAtMs: params.nowMs, updatedAtMs: params.nowMs };
    try {
      await withPgAccountContext(
        this.pool,
        params.accountId,
        async (tx) => {
          await tx.insert(accounts).values({
            id: params.accountId,
            phone: params.phone,
            locale: params.locale,
            ...common,
          });
          await tx.insert(accountMemberships).values({
            id: params.membershipId,
            accountId: params.accountId,
            kind: 'customer',
            ...common,
          });
          await tx.insert(accountPhoneHistory).values({
            id: params.phoneHistoryId,
            accountId: params.accountId,
            phone: params.phone,
            fromMs: BigInt(params.nowMs),
            ...common,
          });
        },
        schema,
      );
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) {
        return false;
      }
      throw err;
    }
  }

  async getAccountState(accountId: UuidV7): Promise<{
    readonly account: IdentityAccountRow;
    readonly memberships: readonly IdentityMembershipRow[];
  } | null> {
    return withPgAccountContext(
      this.pool,
      accountId,
      async (tx) => {
        const [account] = await tx.select().from(accounts).where(eq(accounts.id, accountId));
        if (!account) {
          return null;
        }
        const memberships = await tx
          .select()
          .from(accountMemberships)
          .where(eq(accountMemberships.accountId, accountId))
          .orderBy(accountMemberships.createdAtMs, accountMemberships.id);
        return {
          account: {
            id: account.id,
            phone: account.phone,
            displayName: account.displayName,
            locale: account.locale as IdentityLocale,
            status: account.status as IdentityAccountStatus,
            lastLoginAtMs: account.lastLoginAtMs,
            createdAtMs: BigInt(account.createdAtMs),
          },
          memberships: memberships.map((m) => ({
            id: m.id,
            kind: m.kind as IdentityMembershipKind,
            status: m.status as IdentityMembershipStatus,
            organizationId: m.organizationId,
            branchId: m.branchId,
            regionId: m.regionId,
            roleKeys: parseRoleKeys(m.roleKeysJson),
            lastUsedAtMs: m.lastUsedAtMs,
            secondFactorGraceUntilMs: m.secondFactorGraceUntilMs,
          })),
        };
      },
      schema,
    );
  }

  async recordLogin(accountId: UuidV7, nowMs: UnixMs): Promise<void> {
    await withPgAccountContext(
      this.pool,
      accountId,
      (tx) =>
        tx
          .update(accounts)
          .set({ lastLoginAtMs: BigInt(nowMs), updatedAtMs: nowMs })
          .where(eq(accounts.id, accountId)),
      schema,
    );
  }

  async updateProfile(
    accountId: UuidV7,
    patch: { readonly displayName?: string; readonly locale?: IdentityLocale },
    nowMs: UnixMs,
  ): Promise<void> {
    await withPgAccountContext(
      this.pool,
      accountId,
      (tx) =>
        tx
          .update(accounts)
          .set({
            ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
            ...(patch.locale !== undefined ? { locale: patch.locale } : {}),
            updatedAtMs: nowMs,
          })
          .where(eq(accounts.id, accountId)),
      schema,
    );
  }

  /** Name of an organization a membership points at, for the role chooser. */
  async getOrganizationName(organizationId: UuidV7): Promise<string | null> {
    return withPgTenantContext(this.pool, organizationId, async (tx) => {
      const [row] = await tx
        .select({ name: cloudOrganizations.name })
        .from(cloudOrganizations)
        .where(eq(cloudOrganizations.id, organizationId));
      return row?.name ?? null;
    });
  }

  // ---- sessions ----

  async createSession(params: {
    readonly sessionId: UuidV7;
    readonly accountId: UuidV7;
    readonly tokenHash: string;
    readonly platform: IdentityPlatform;
    readonly deviceId: string;
    readonly deviceName: string | null;
    readonly ip: string;
    readonly userAgent: string;
    readonly expiresAtMs: UnixMs;
    readonly activeMembershipId: UuidV7 | null;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await withPgAccountContext(
      this.pool,
      params.accountId,
      (tx) =>
        tx.insert(accountSessions).values({
          id: params.sessionId,
          accountId: params.accountId,
          tokenHash: params.tokenHash,
          platform: params.platform,
          deviceId: params.deviceId,
          deviceName: params.deviceName,
          ip: params.ip,
          userAgent: params.userAgent,
          expiresAtMs: BigInt(params.expiresAtMs),
          lastSeenAtMs: BigInt(params.nowMs),
          activeMembershipId: params.activeMembershipId,
          createdAtMs: params.nowMs,
          updatedAtMs: params.nowMs,
        }),
      schema,
    );
  }

  async getSession(accountId: UuidV7, sessionId: UuidV7): Promise<IdentitySessionRow | null> {
    const rows = await this.selectSessions(accountId, sessionId);
    return rows[0] ?? null;
  }

  /** Sessions that are neither revoked nor expired, newest first. */
  async listLiveSessions(accountId: UuidV7, nowMs: UnixMs): Promise<IdentitySessionRow[]> {
    const rows = await this.selectSessions(accountId, null);
    return rows
      .filter((s) => s.revokedAtMs === null && s.expiresAtMs > BigInt(nowMs))
      .sort((a, b) => (a.lastSeenAtMs < b.lastSeenAtMs ? 1 : -1));
  }

  private async selectSessions(
    accountId: UuidV7,
    sessionId: UuidV7 | null,
  ): Promise<IdentitySessionRow[]> {
    return withPgAccountContext(
      this.pool,
      accountId,
      async (tx) => {
        const rows = await tx
          .select()
          .from(accountSessions)
          .where(
            sessionId === null
              ? eq(accountSessions.accountId, accountId)
              : and(eq(accountSessions.accountId, accountId), eq(accountSessions.id, sessionId)),
          );
        return rows.map((s) => ({
          id: s.id,
          accountId: s.accountId,
          platform: s.platform as IdentityPlatform,
          deviceId: s.deviceId,
          deviceName: s.deviceName,
          expiresAtMs: s.expiresAtMs,
          lastSeenAtMs: s.lastSeenAtMs,
          revokedAtMs: s.revokedAtMs,
          activeMembershipId: s.activeMembershipId,
          secondFactorAtMs: s.secondFactorAtMs,
          createdAtMs: BigInt(s.createdAtMs),
        }));
      },
      schema,
    );
  }

  /**
   * Replaces the refresh secret. Succeeds only if `currentTokenHash` is still the live one and
   * the session is alive, so two concurrent refreshes cannot both win.
   */
  async rotateSession(params: {
    readonly accountId: UuidV7;
    readonly sessionId: UuidV7;
    readonly currentTokenHash: string;
    readonly nextTokenHash: string;
    readonly expiresAtMs: UnixMs;
    readonly ip: string;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    const updated = await withPgAccountContext(
      this.pool,
      params.accountId,
      (tx) =>
        tx
          .update(accountSessions)
          .set({
            tokenHash: params.nextTokenHash,
            prevTokenHash: params.currentTokenHash,
            expiresAtMs: BigInt(params.expiresAtMs),
            lastSeenAtMs: BigInt(params.nowMs),
            ip: params.ip,
            updatedAtMs: params.nowMs,
          })
          .where(
            and(
              eq(accountSessions.id, params.sessionId),
              eq(accountSessions.tokenHash, params.currentTokenHash),
              isNull(accountSessions.revokedAtMs),
              gte(accountSessions.expiresAtMs, BigInt(params.nowMs)),
            ),
          )
          .returning({ id: accountSessions.id }),
      schema,
    );
    return updated.length === 1;
  }

  /** Closes one session, or every live session except `keepSessionId`. Returns how many. */
  async revokeSessions(params: {
    readonly accountId: UuidV7;
    readonly onlySessionId?: UuidV7;
    readonly keepSessionId?: UuidV7;
    readonly nowMs: UnixMs;
  }): Promise<number> {
    const updated = await withPgAccountContext(
      this.pool,
      params.accountId,
      (tx) =>
        tx
          .update(accountSessions)
          .set({ revokedAtMs: BigInt(params.nowMs), updatedAtMs: params.nowMs })
          .where(
            and(
              eq(accountSessions.accountId, params.accountId),
              isNull(accountSessions.revokedAtMs),
              params.onlySessionId ? eq(accountSessions.id, params.onlySessionId) : undefined,
              params.keepSessionId ? ne(accountSessions.id, params.keepSessionId) : undefined,
            ),
          )
          .returning({ id: accountSessions.id }),
      schema,
    );
    return updated.length;
  }

  async setActiveMembership(params: {
    readonly accountId: UuidV7;
    readonly sessionId: UuidV7;
    readonly membershipId: UuidV7;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await withPgAccountContext(
      this.pool,
      params.accountId,
      async (tx) => {
        await tx
          .update(accountSessions)
          .set({ activeMembershipId: params.membershipId, updatedAtMs: params.nowMs })
          .where(eq(accountSessions.id, params.sessionId));
        await tx
          .update(accountMemberships)
          .set({ lastUsedAtMs: BigInt(params.nowMs), updatedAtMs: params.nowMs })
          .where(eq(accountMemberships.id, params.membershipId));
      },
      schema,
    );
  }

  /** Housekeeping: sessions that expired long ago are marked revoked (rows are never deleted). */
  async revokeExpiredSessions(accountId: UuidV7, nowMs: UnixMs): Promise<void> {
    await withPgAccountContext(
      this.pool,
      accountId,
      (tx) =>
        tx
          .update(accountSessions)
          .set({ revokedAtMs: BigInt(nowMs), updatedAtMs: nowMs })
          .where(
            and(
              eq(accountSessions.accountId, accountId),
              isNull(accountSessions.revokedAtMs),
              lt(accountSessions.expiresAtMs, BigInt(nowMs)),
            ),
          ),
      schema,
    );
  }
}
