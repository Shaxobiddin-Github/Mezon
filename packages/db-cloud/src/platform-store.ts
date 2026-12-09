import { type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type pg from 'pg';

/** PostgreSQL role of the platform (superadmin) pool. Never the tenant runtime role. */
export const PG_PLATFORM_ROLE_NAME = 'mezon_platform';

export type PlatformAdminStatus = 'active' | 'disabled';
/** Everything; support-desk work only; read only. */
export interface PlatformDatabaseHealth {
  readonly latencyMs: number;
  readonly sizeBytes: number | null;
  readonly connections: number | null;
  readonly maxConnections: number | null;
  readonly version: string | null;
}

export interface PlatformShiftRow {
  readonly id: UuidV7;
  readonly adminId: UuidV7;
  readonly startedAtMs: bigint;
  readonly endedAtMs: bigint | null;
  readonly endedBy: 'self' | 'superadmin' | null;
  readonly breakStartedAtMs: bigint | null;
  readonly breakTotalMs: bigint;
  readonly breakCount: number;
  readonly lastActivityAtMs: bigint;
  readonly idleMarks: number;
  readonly idleTotalMs: bigint;
}

/** What one staff member did in a period, counted from the audit journal. */
export interface PlatformStaffActionCount {
  readonly adminId: UuidV7;
  readonly action: string;
  readonly count: number;
}

export type PlatformAdminRole = 'superadmin' | 'support' | 'viewer';
export type PlatformOrganizationStatus = 'active' | 'blocked';
export type PlatformAuditOutcome = 'ok' | 'denied' | 'error';

export interface PlatformAdminRow {
  readonly id: UuidV7;
  readonly login: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly totpSecretEnc: string;
  readonly totpLastStep: bigint;
  readonly status: PlatformAdminStatus;
  readonly role: PlatformAdminRole;
  readonly failedLoginAttempts: number;
  readonly lockedUntilMs: bigint | null;
  readonly lastLoginAtMs: bigint | null;
}

export interface PlatformSessionRow {
  readonly id: UuidV7;
  readonly adminId: UuidV7;
  readonly tokenHash: string;
  readonly expiresAtMs: bigint;
  readonly revokedAtMs: bigint | null;
  readonly confirmedUntilMs: bigint | null;
}

export interface PlatformAuditEntry {
  readonly adminId: UuidV7 | null;
  readonly adminLogin: string;
  readonly action: string;
  readonly outcome: PlatformAuditOutcome;
  readonly targetOrgId?: string | null;
  readonly targetType?: string | null;
  readonly targetId?: string | null;
  readonly ip: string;
  readonly userAgent: string;
  /** Non-secret details only: never a password, a token or a one-time code. */
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
  readonly nowMs: UnixMs;
}

export interface PlatformAuditRow {
  readonly id: string;
  readonly createdAtMs: bigint;
  readonly adminId: string | null;
  readonly adminLogin: string;
  readonly action: string;
  readonly outcome: PlatformAuditOutcome;
  readonly targetOrgId: string | null;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly ip: string;
  readonly userAgent: string;
  readonly detailsJson: string;
}

export interface PlatformOrganizationListRow {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly createdAtMs: bigint;
  readonly stores: number;
  readonly users: number;
  readonly activeDevices: number;
  readonly lastDeviceSeenAtMs: bigint | null;
  /** Index columns of the newest non-revoked licence. Informational: not signature-verified. */
  readonly licencePlan: string | null;
  readonly licenceValidUntilMs: bigint | null;
}

export interface PlatformUserRow {
  readonly id: string;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly username: string;
  readonly login: string | null;
  readonly role: string;
  readonly status: string;
  readonly lockedUntilMs: bigint | null;
  readonly createdAtMs: bigint;
  /** Cabinet sign-ins that can still be continued (not revoked, not expired). */
  readonly activeSessions: number;
  /** When the newest of those sign-ins was made or last renewed. */
  readonly lastSessionAtMs: bigint | null;
}

export interface PlatformStoreRow {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly isActive: boolean;
  readonly createdAtMs: bigint;
}

export interface PlatformDeviceRow {
  readonly id: string;
  readonly storeId: string;
  readonly deviceId: string;
  readonly name: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly status: string;
  readonly lastSeenAtMs: bigint;
}

export interface PlatformTotals {
  readonly organizations: number;
  readonly blockedOrganizations: number;
  readonly stores: number;
  readonly users: number;
  readonly activeDevices: number;
}

/** What needs an operator's eye right now; every list is capped, the counts are exact. */
export interface PlatformAttention {
  /** Active registers that have not contacted the cloud since `silentSinceMs`. */
  readonly silentDevicesCount: number;
  readonly silentDevices: ReadonlyArray<{
    readonly organizationId: string;
    readonly organizationName: string;
    readonly storeName: string;
    readonly deviceName: string;
    readonly lastSeenAtMs: bigint;
  }>;
  /** Organizations whose newest non-revoked licence ends before `licenceBeforeMs` (or has ended). */
  readonly expiringLicencesCount: number;
  readonly expiringLicences: ReadonlyArray<{
    readonly organizationId: string;
    readonly organizationName: string;
    readonly plan: string;
    readonly validUntilMs: bigint;
  }>;
  readonly lockedUsers: number;
  readonly newOrganizations: number;
  readonly failedStaffLogins: number;
}

/** A `platform_shifts` row as the driver returns it. */
interface ShiftSqlRow {
  id: string;
  admin_id: string;
  started_at_ms: string | bigint;
  ended_at_ms: string | bigint | null;
  ended_by: 'self' | 'superadmin' | null;
  break_started_at_ms: string | bigint | null;
  break_total_ms: string | bigint;
  break_count: number;
  last_activity_at_ms: string | bigint;
  idle_marks: number;
  idle_total_ms: string | bigint;
}

const big = (v: string | number | bigint): bigint => BigInt(v);
const bigOrNull = (v: string | number | bigint | null): bigint | null =>
  v === null ? null : BigInt(v);

/** `%` and `_` typed by the operator are searched literally. */
function likePattern(search: string): string {
  return `%${search.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

async function inTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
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

/**
 * Startup self-check of the platform pool: it must be exactly `mezon_platform`, never a superuser
 * or BYPASSRLS role, and never the tenant runtime role.
 */
export async function assertPlatformRole(pool: pg.Pool): Promise<void> {
  const res = await pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
    'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
  );
  const row = res.rows[0];
  if (!row || row.rolname !== PG_PLATFORM_ROLE_NAME || row.rolsuper || row.rolbypassrls) {
    throw new Error(
      `Platform database check failed: PLATFORM_DATABASE_URL must connect as "${PG_PLATFORM_ROLE_NAME}" (no superuser, no bypassrls), got "${row?.rolname ?? 'unknown'}"`,
    );
  }
}

/**
 * Persistence of the platform (superadmin) panel. Runs on its OWN pool as `mezon_platform`: that
 * role sees every organization (explicit `*_platform_admin` policies on a fixed list of tables) and
 * owns the `platform_*` tables, which the tenant runtime role cannot touch.
 */
export class PlatformStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly idGen: { nextId(): UuidV7 },
  ) {}

  // ---------------------------------------------------------------- admins and sessions

  private static readonly ADMIN_COLUMNS = `id, login, display_name, password_hash, totp_secret_enc,
    totp_last_step, status, role, failed_login_attempts, locked_until_ms, last_login_at_ms`;

  private static mapAdmin(r: {
    id: string;
    login: string;
    display_name: string;
    password_hash: string;
    totp_secret_enc: string;
    totp_last_step: string | bigint;
    status: string;
    role: string;
    failed_login_attempts: number;
    locked_until_ms: string | bigint | null;
    last_login_at_ms: string | bigint | null;
  }): PlatformAdminRow {
    return {
      id: parseUuidV7(r.id),
      login: r.login,
      displayName: r.display_name,
      passwordHash: r.password_hash,
      totpSecretEnc: r.totp_secret_enc,
      totpLastStep: big(r.totp_last_step),
      status: r.status === 'active' ? 'active' : 'disabled',
      // An unknown value can only mean a newer server wrote it: treat it as the least power.
      role: r.role === 'superadmin' || r.role === 'support' ? r.role : 'viewer',
      failedLoginAttempts: Number(r.failed_login_attempts),
      lockedUntilMs: bigOrNull(r.locked_until_ms),
      lastLoginAtMs: bigOrNull(r.last_login_at_ms),
    };
  }

  async findAdminByLogin(login: string): Promise<PlatformAdminRow | null> {
    const res = await this.pool.query(
      `SELECT ${PlatformStore.ADMIN_COLUMNS} FROM platform_admins WHERE login = $1 LIMIT 1`,
      [login.trim().toLowerCase()],
    );
    const row = res.rows[0] as Parameters<typeof PlatformStore.mapAdmin>[0] | undefined;
    return row ? PlatformStore.mapAdmin(row) : null;
  }

  async getAdminById(id: UuidV7): Promise<PlatformAdminRow | null> {
    const res = await this.pool.query(
      `SELECT ${PlatformStore.ADMIN_COLUMNS} FROM platform_admins WHERE id = $1 LIMIT 1`,
      [id],
    );
    const row = res.rows[0] as Parameters<typeof PlatformStore.mapAdmin>[0] | undefined;
    return row ? PlatformStore.mapAdmin(row) : null;
  }

  async listAdmins(): Promise<
    Array<
      Pick<PlatformAdminRow, 'id' | 'login' | 'displayName' | 'status' | 'role' | 'lastLoginAtMs'>
    >
  > {
    const res = await this.pool.query(
      `SELECT ${PlatformStore.ADMIN_COLUMNS} FROM platform_admins ORDER BY login`,
    );
    return (res.rows as Array<Parameters<typeof PlatformStore.mapAdmin>[0]>).map((r) => {
      const a = PlatformStore.mapAdmin(r);
      return {
        id: a.id,
        login: a.login,
        displayName: a.displayName,
        status: a.status,
        role: a.role,
        lastLoginAtMs: a.lastLoginAtMs,
      };
    });
  }

  /** Creates a superadmin, or replaces the credentials of an existing one. */
  async upsertAdmin(params: {
    readonly login: string;
    readonly displayName: string;
    readonly passwordHash: string;
    readonly totpSecretEnc: string;
    /** For a new account (default: superadmin). An existing account keeps its role. */
    readonly role?: PlatformAdminRole;
    readonly nowMs: UnixMs;
  }): Promise<{ readonly id: UuidV7; readonly created: boolean }> {
    const login = params.login.trim().toLowerCase();
    return inTransaction(this.pool, async (client) => {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM platform_admins WHERE login = $1 FOR UPDATE',
        [login],
      );
      const found = existing.rows[0];
      if (found) {
        await client.query(
          `UPDATE platform_admins
              SET display_name = $2, password_hash = $3, totp_secret_enc = $4, totp_last_step = 0,
                  status = 'active', failed_login_attempts = 0, locked_until_ms = NULL,
                  updated_at_ms = $5
            WHERE id = $1`,
          [
            found.id,
            params.displayName,
            params.passwordHash,
            params.totpSecretEnc,
            String(params.nowMs),
          ],
        );
        // New credentials end every open session of that admin.
        await client.query(
          `UPDATE platform_sessions SET revoked_at_ms = $2, updated_at_ms = $2
            WHERE admin_id = $1 AND revoked_at_ms IS NULL`,
          [found.id, String(params.nowMs)],
        );
        return { id: parseUuidV7(found.id), created: false };
      }
      const id = this.idGen.nextId();
      await client.query(
        `INSERT INTO platform_admins (id, created_at_ms, updated_at_ms, login, display_name,
           password_hash, totp_secret_enc, role)
         VALUES ($1, $2, $2, $3, $4, $5, $6, $7)`,
        [
          id,
          String(params.nowMs),
          login,
          params.displayName,
          params.passwordHash,
          params.totpSecretEnc,
          params.role ?? 'superadmin',
        ],
      );
      return { id, created: true };
    });
  }

  /**
   * Changes what a staff member may do. Open sessions are ended, so the next request already
   * runs with the new role. Returns the previous role, or `null` when there is no such account.
   */
  async setAdminRole(
    login: string,
    role: PlatformAdminRole,
    nowMs: UnixMs,
  ): Promise<PlatformAdminRole | null> {
    return inTransaction(this.pool, async (client) => {
      const cur = await client.query<{ id: string; role: string }>(
        'SELECT id, role FROM platform_admins WHERE login = $1 FOR UPDATE',
        [login.trim().toLowerCase()],
      );
      const row = cur.rows[0];
      if (!row) return null;
      await client.query('UPDATE platform_admins SET role = $2, updated_at_ms = $3 WHERE id = $1', [
        row.id,
        role,
        String(nowMs),
      ]);
      await client.query(
        `UPDATE platform_sessions SET revoked_at_ms = $2, updated_at_ms = $2
          WHERE admin_id = $1 AND revoked_at_ms IS NULL`,
        [row.id, String(nowMs)],
      );
      return row.role === 'superadmin' || row.role === 'support' ? row.role : 'viewer';
    });
  }

  /** Disables (or re-enables) a superadmin; disabling ends every open session. */
  async setAdminStatus(
    login: string,
    status: PlatformAdminStatus,
    nowMs: UnixMs,
  ): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE platform_admins SET status = $2, updated_at_ms = $3 WHERE login = $1 RETURNING id`,
        [login.trim().toLowerCase(), status, String(nowMs)],
      );
      const row = res.rows[0];
      if (!row) return false;
      if (status === 'disabled') {
        await client.query(
          `UPDATE platform_sessions SET revoked_at_ms = $2, updated_at_ms = $2
            WHERE admin_id = $1 AND revoked_at_ms IS NULL`,
          [row.id, String(nowMs)],
        );
      }
      return true;
    });
  }

  async recordAdminLoginFailure(params: {
    readonly adminId: UuidV7;
    readonly attempts: number;
    readonly lockedUntilMs: UnixMs | null;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await this.pool.query(
      `UPDATE platform_admins
          SET failed_login_attempts = $2, locked_until_ms = $3, updated_at_ms = $4
        WHERE id = $1`,
      [
        params.adminId,
        params.attempts,
        params.lockedUntilMs === null ? null : String(params.lockedUntilMs),
        String(params.nowMs),
      ],
    );
  }

  /**
   * Accepts a TOTP time step exactly once: the row is updated only when the step is newer than the
   * last accepted one, so a captured code cannot be replayed (even by a parallel request).
   */
  async acceptTotpStepAndRecordLogin(
    adminId: UuidV7,
    step: bigint,
    nowMs: UnixMs,
  ): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE platform_admins
          SET totp_last_step = $2, failed_login_attempts = 0, locked_until_ms = NULL,
              last_login_at_ms = $3, updated_at_ms = $3
        WHERE id = $1 AND totp_last_step < $2`,
      [adminId, String(step), String(nowMs)],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async createSession(params: {
    readonly adminId: UuidV7;
    readonly tokenHash: string;
    readonly expiresAtMs: UnixMs;
    readonly ip: string;
    readonly userAgent: string;
    readonly confirmedUntilMs: UnixMs;
    readonly nowMs: UnixMs;
  }): Promise<UuidV7> {
    const id = this.idGen.nextId();
    await this.pool.query(
      `INSERT INTO platform_sessions (id, created_at_ms, updated_at_ms, admin_id, token_hash,
         expires_at_ms, ip, user_agent, confirmed_until_ms)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        String(params.nowMs),
        params.adminId,
        params.tokenHash,
        String(params.expiresAtMs),
        params.ip,
        params.userAgent,
        String(params.confirmedUntilMs),
      ],
    );
    return id;
  }

  private static mapSession(r: {
    id: string;
    admin_id: string;
    token_hash: string;
    expires_at_ms: string | bigint;
    revoked_at_ms: string | bigint | null;
    confirmed_until_ms: string | bigint | null;
  }): PlatformSessionRow {
    return {
      id: parseUuidV7(r.id),
      adminId: parseUuidV7(r.admin_id),
      tokenHash: r.token_hash,
      expiresAtMs: big(r.expires_at_ms),
      revokedAtMs: bigOrNull(r.revoked_at_ms),
      confirmedUntilMs: bigOrNull(r.confirmed_until_ms),
    };
  }

  async getSession(id: UuidV7): Promise<PlatformSessionRow | null> {
    const res = await this.pool.query(
      `SELECT id, admin_id, token_hash, expires_at_ms, revoked_at_ms, confirmed_until_ms
         FROM platform_sessions WHERE id = $1 LIMIT 1`,
      [id],
    );
    const row = res.rows[0] as Parameters<typeof PlatformStore.mapSession>[0] | undefined;
    return row ? PlatformStore.mapSession(row) : null;
  }

  /**
   * Rotates the refresh secret of a live session. Returns the session when the old secret was the
   * current one; `null` otherwise. A wrong secret for a known session id is treated as theft: the
   * session is revoked (committed) before `null` is returned. The same happens to a session that
   * was left idle longer than `idleLimitMs`.
   */
  async rotateSession(params: {
    readonly sessionId: UuidV7;
    readonly oldTokenHash: string;
    readonly newTokenHash: string;
    readonly nowMs: UnixMs;
    /** A session not refreshed for this long is closed instead of rotated. */
    readonly idleLimitMs: number;
  }): Promise<PlatformSessionRow | null> {
    return inTransaction(this.pool, async (client) => {
      const res = await client.query(
        `SELECT id, admin_id, token_hash, expires_at_ms, revoked_at_ms, confirmed_until_ms, updated_at_ms
           FROM platform_sessions WHERE id = $1 FOR UPDATE`,
        [params.sessionId],
      );
      const raw = res.rows[0] as
        (Parameters<typeof PlatformStore.mapSession>[0] & { updated_at_ms: string }) | undefined;
      if (!raw) return null;
      const session = PlatformStore.mapSession(raw);
      if (session.revokedAtMs !== null || session.expiresAtMs <= BigInt(params.nowMs)) return null;
      const idle = BigInt(params.nowMs) - BigInt(raw.updated_at_ms) > BigInt(params.idleLimitMs);
      if (idle || session.tokenHash !== params.oldTokenHash) {
        await client.query(
          `UPDATE platform_sessions SET revoked_at_ms = $2, updated_at_ms = $2 WHERE id = $1`,
          [session.id, String(params.nowMs)],
        );
        return null;
      }
      await client.query(
        `UPDATE platform_sessions SET token_hash = $2, updated_at_ms = $3 WHERE id = $1`,
        [session.id, params.newTokenHash, String(params.nowMs)],
      );
      return { ...session, tokenHash: params.newTokenHash };
    });
  }

  /**
   * Accepts an authenticator step for a repeated confirmation (never twice the same step) and
   * marks the session as confirmed until `untilMs`. False when the code was already used.
   */
  async confirmSession(params: {
    readonly sessionId: UuidV7;
    readonly adminId: UuidV7;
    readonly step: bigint;
    readonly untilMs: UnixMs;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const used = await client.query(
        `UPDATE platform_admins SET totp_last_step = $2, updated_at_ms = $3
          WHERE id = $1 AND totp_last_step < $2`,
        [params.adminId, String(params.step), String(params.nowMs)],
      );
      if ((used.rowCount ?? 0) === 0) return false;
      await client.query(
        `UPDATE platform_sessions SET confirmed_until_ms = $3, updated_at_ms = $4
          WHERE id = $1 AND admin_id = $2 AND revoked_at_ms IS NULL`,
        [params.sessionId, params.adminId, String(params.untilMs), String(params.nowMs)],
      );
      return true;
    });
  }

  async revokeSession(id: UuidV7, nowMs: UnixMs): Promise<void> {
    await this.pool.query(
      `UPDATE platform_sessions SET revoked_at_ms = $2, updated_at_ms = $2
        WHERE id = $1 AND revoked_at_ms IS NULL`,
      [id, String(nowMs)],
    );
  }

  // ---------------------------------------------------------------- audit journal

  async appendAudit(entry: PlatformAuditEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO platform_audit_log (id, created_at_ms, updated_at_ms, admin_id, admin_login,
         action, outcome, target_org_id, target_type, target_id, ip, user_agent, details_json)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        this.idGen.nextId(),
        String(entry.nowMs),
        entry.adminId,
        entry.adminLogin.slice(0, 200),
        entry.action,
        entry.outcome,
        entry.targetOrgId ?? null,
        entry.targetType ?? null,
        entry.targetId ?? null,
        entry.ip.slice(0, 100),
        entry.userAgent.slice(0, 300),
        JSON.stringify(entry.details ?? {}),
      ],
    );
  }

  /** Newest first. `beforeMs` pages backwards; at most 200 rows per call. */
  async listAudit(params: {
    readonly organizationId?: string;
    readonly action?: string;
    readonly beforeMs?: bigint;
    readonly limit: number;
  }): Promise<PlatformAuditRow[]> {
    const limit = Math.min(Math.max(params.limit, 1), 200);
    const res = await this.pool.query<{
      id: string;
      created_at_ms: string | bigint;
      admin_id: string | null;
      admin_login: string;
      action: string;
      outcome: PlatformAuditOutcome;
      target_org_id: string | null;
      target_type: string | null;
      target_id: string | null;
      ip: string;
      user_agent: string;
      details_json: string;
    }>(
      `SELECT id, created_at_ms, admin_id, admin_login, action, outcome, target_org_id, target_type,
              target_id, ip, user_agent, details_json
         FROM platform_audit_log
        WHERE ($1::text IS NULL OR target_org_id = $1)
          AND ($2::text IS NULL OR action = $2)
          AND ($3::bigint IS NULL OR created_at_ms < $3)
        ORDER BY created_at_ms DESC, id DESC
        LIMIT $4`,
      [
        params.organizationId ?? null,
        params.action ?? null,
        params.beforeMs === undefined ? null : String(params.beforeMs),
        limit,
      ],
    );
    return res.rows.map((r) => ({
      id: r.id,
      createdAtMs: big(r.created_at_ms),
      adminId: r.admin_id,
      adminLogin: r.admin_login,
      action: r.action,
      outcome: r.outcome,
      targetOrgId: r.target_org_id,
      targetType: r.target_type,
      targetId: r.target_id,
      ip: r.ip,
      userAgent: r.user_agent,
      detailsJson: r.details_json,
    }));
  }

  // ---------------------------------------------------------------- staff shifts

  private static readonly SHIFT_COLUMNS = `id, admin_id, started_at_ms, ended_at_ms, ended_by,
    break_started_at_ms, break_total_ms, break_count, last_activity_at_ms, idle_marks, idle_total_ms`;

  private static mapShift(r: ShiftSqlRow): PlatformShiftRow {
    return {
      id: r.id as UuidV7,
      adminId: r.admin_id as UuidV7,
      startedAtMs: big(r.started_at_ms),
      endedAtMs: bigOrNull(r.ended_at_ms),
      endedBy: r.ended_by,
      breakStartedAtMs: bigOrNull(r.break_started_at_ms),
      breakTotalMs: big(r.break_total_ms),
      breakCount: r.break_count,
      lastActivityAtMs: big(r.last_activity_at_ms),
      idleMarks: r.idle_marks,
      idleTotalMs: big(r.idle_total_ms),
    };
  }

  async getOpenShift(adminId: UuidV7): Promise<PlatformShiftRow | null> {
    const res = await this.pool.query<ShiftSqlRow>(
      `SELECT ${PlatformStore.SHIFT_COLUMNS} FROM platform_shifts
        WHERE admin_id = $1 AND ended_at_ms IS NULL`,
      [adminId],
    );
    const row = res.rows[0];
    return row ? PlatformStore.mapShift(row) : null;
  }

  /** Opens a shift. Null when the staff member already has one open (one at a time). */
  async startShift(adminId: UuidV7, nowMs: UnixMs): Promise<PlatformShiftRow | null> {
    const res = await this.pool.query<ShiftSqlRow>(
      `INSERT INTO platform_shifts (id, created_at_ms, updated_at_ms, admin_id, started_at_ms,
         last_activity_at_ms)
       VALUES ($1, $2, $2, $3, $2, $2)
       ON CONFLICT (admin_id) WHERE ended_at_ms IS NULL DO NOTHING
       RETURNING ${PlatformStore.SHIFT_COLUMNS}`,
      [this.idGen.nextId(), String(nowMs), adminId],
    );
    const row = res.rows[0];
    return row ? PlatformStore.mapShift(row) : null;
  }

  /**
   * Starts or ends a break in the open shift. Null when there is no open shift or the break is
   * already in the asked state. Ending a break restarts the idle clock: a break is not idleness.
   */
  async setShiftBreak(
    adminId: UuidV7,
    onBreak: boolean,
    nowMs: UnixMs,
  ): Promise<PlatformShiftRow | null> {
    const res = onBreak
      ? await this.pool.query<ShiftSqlRow>(
          `UPDATE platform_shifts
              SET break_started_at_ms = $2, break_count = break_count + 1, updated_at_ms = $2
            WHERE admin_id = $1 AND ended_at_ms IS NULL AND break_started_at_ms IS NULL
        RETURNING ${PlatformStore.SHIFT_COLUMNS}`,
          [adminId, String(nowMs)],
        )
      : await this.pool.query<ShiftSqlRow>(
          `UPDATE platform_shifts
              SET break_total_ms = break_total_ms + GREATEST($2::bigint - break_started_at_ms, 0),
                  break_started_at_ms = NULL, last_activity_at_ms = $2, updated_at_ms = $2
            WHERE admin_id = $1 AND ended_at_ms IS NULL AND break_started_at_ms IS NOT NULL
        RETURNING ${PlatformStore.SHIFT_COLUMNS}`,
          [adminId, String(nowMs)],
        );
    const row = res.rows[0];
    return row ? PlatformStore.mapShift(row) : null;
  }

  /** Closes the open shift (a running break ends with it). Null when none is open. */
  async endShift(
    adminId: UuidV7,
    endedBy: 'self' | 'superadmin',
    nowMs: UnixMs,
  ): Promise<PlatformShiftRow | null> {
    const res = await this.pool.query<ShiftSqlRow>(
      `UPDATE platform_shifts
          SET ended_at_ms = $2, ended_by = $3, updated_at_ms = $2,
              break_total_ms = break_total_ms
                + CASE WHEN break_started_at_ms IS NULL THEN 0
                       ELSE GREATEST($2::bigint - break_started_at_ms, 0) END,
              break_started_at_ms = NULL
        WHERE admin_id = $1 AND ended_at_ms IS NULL
    RETURNING ${PlatformStore.SHIFT_COLUMNS}`,
      [adminId, String(nowMs), endedBy],
    );
    const row = res.rows[0];
    return row ? PlatformStore.mapShift(row) : null;
  }

  /**
   * Notes that the staff member is at work. A silence longer than `idleMs` since the last request
   * (breaks excluded) adds one idle mark and its length. Writes at most once per `minGapMs`, so a
   * busy screen does not turn every request into an update.
   */
  async touchShift(params: {
    readonly adminId: UuidV7;
    readonly nowMs: UnixMs;
    readonly idleMs: number;
    readonly minGapMs: number;
  }): Promise<void> {
    await this.pool.query<ShiftSqlRow>(
      `UPDATE platform_shifts
          SET idle_marks = idle_marks
                + CASE WHEN $2::bigint - last_activity_at_ms > $3::bigint THEN 1 ELSE 0 END,
              idle_total_ms = idle_total_ms
                + CASE WHEN $2::bigint - last_activity_at_ms > $3::bigint
                       THEN $2::bigint - last_activity_at_ms ELSE 0 END,
              last_activity_at_ms = $2, updated_at_ms = $2
        WHERE admin_id = $1 AND ended_at_ms IS NULL AND break_started_at_ms IS NULL
          AND $2::bigint - last_activity_at_ms > $4::bigint`,
      [params.adminId, String(params.nowMs), String(params.idleMs), String(params.minGapMs)],
    );
  }

  /** Shifts that started in the period, newest first; at most 1000. */
  async listShifts(params: {
    readonly fromMs: bigint;
    readonly toMs: bigint;
  }): Promise<PlatformShiftRow[]> {
    const res = await this.pool.query<ShiftSqlRow>(
      `SELECT ${PlatformStore.SHIFT_COLUMNS} FROM platform_shifts
        WHERE started_at_ms >= $1 AND started_at_ms < $2
        ORDER BY started_at_ms DESC, id DESC
        LIMIT 1000`,
      [String(params.fromMs), String(params.toMs)],
    );
    return res.rows.map((r) => PlatformStore.mapShift(r));
  }

  /** Completed actions per staff member and action name in the period, from the audit journal. */
  async countStaffActions(params: {
    readonly fromMs: bigint;
    readonly toMs: bigint;
  }): Promise<PlatformStaffActionCount[]> {
    const res = await this.pool.query<{ admin_id: string; action: string; n: string }>(
      `SELECT admin_id, action, count(*)::text AS n
         FROM platform_audit_log
        WHERE created_at_ms >= $1 AND created_at_ms < $2
          AND outcome = 'ok' AND admin_id IS NOT NULL
        GROUP BY admin_id, action`,
      [String(params.fromMs), String(params.toMs)],
    );
    return res.rows.map((r) => ({
      adminId: r.admin_id as UuidV7,
      action: r.action,
      count: Number(r.n),
    }));
  }

  // ---------------------------------------------------------------- server health

  /**
   * How the database is doing, as far as this role can see: how fast it answers, how big it is and
   * how many of its connections are taken. A figure the role may not read comes back as null.
   */
  async getDatabaseHealth(): Promise<PlatformDatabaseHealth> {
    const started = process.hrtime.bigint();
    await this.pool.query('SELECT 1');
    const latencyMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
    const one = async <T>(sql: string, pick: (row: Record<string, string>) => T) => {
      try {
        const res = await this.pool.query<Record<string, string>>(sql);
        const row = res.rows[0];
        return row ? pick(row) : null;
      } catch {
        return null;
      }
    };
    const [sizeBytes, connections, maxConnections, version] = await Promise.all([
      one('SELECT pg_database_size(current_database())::text AS v', (r) => Number(r.v)),
      one(
        'SELECT count(*)::text AS v FROM pg_stat_activity WHERE datname = current_database()',
        (r) => Number(r.v),
      ),
      one("SELECT current_setting('max_connections') AS v", (r) => Number(r.v)),
      one("SELECT current_setting('server_version') AS v", (r) => r.v ?? null),
    ]);
    return { latencyMs, sizeBytes, connections, maxConnections, version };
  }

  // ---------------------------------------------------------------- organizations

  async getTotals(): Promise<PlatformTotals> {
    const res = await this.pool.query<{
      organizations: string;
      blocked: string;
      stores: string;
      users: string;
      devices: string;
    }>(
      `SELECT
         (SELECT count(*) FROM cloud_organizations) AS organizations,
         (SELECT count(*) FROM cloud_organizations WHERE status <> 'active') AS blocked,
         (SELECT count(*) FROM cloud_stores WHERE is_active = true) AS stores,
         (SELECT count(*) FROM cloud_users) AS users,
         (SELECT count(*) FROM cloud_devices WHERE status = 'active') AS devices`,
    );
    const r = res.rows[0];
    return {
      organizations: Number(r?.organizations ?? 0),
      blockedOrganizations: Number(r?.blocked ?? 0),
      stores: Number(r?.stores ?? 0),
      users: Number(r?.users ?? 0),
      activeDevices: Number(r?.devices ?? 0),
    };
  }

  /**
   * The home screen's "needs attention" data. `nowMs` is passed in so the windows are testable:
   * registers silent for `silentMs`, licences ending within `licenceMs`, organizations created
   * within `newMs`, refused staff sign-ins within `failedMs`.
   */
  async getAttention(params: {
    readonly nowMs: UnixMs;
    readonly silentMs: number;
    readonly licenceMs: number;
    readonly newMs: number;
    readonly failedMs: number;
  }): Promise<PlatformAttention> {
    const now = BigInt(params.nowMs);
    const silentBefore = String(now - BigInt(params.silentMs));
    const licenceBefore = String(now + BigInt(params.licenceMs));
    const silent = await this.pool.query<{
      organization_id: string;
      organization_name: string;
      store_name: string | null;
      name: string;
      last_seen_at_ms: string | bigint;
      total: string;
    }>(
      `SELECT d.organization_id, o.name AS organization_name, s.name AS store_name, d.name,
              d.last_seen_at_ms, count(*) OVER () AS total
         FROM cloud_devices d
         JOIN cloud_organizations o ON o.id = d.organization_id
         LEFT JOIN cloud_stores s ON s.organization_id = d.organization_id AND s.id::text = d.store_id
        WHERE d.status = 'active' AND o.status = 'active' AND d.last_seen_at_ms < $1
        ORDER BY d.last_seen_at_ms DESC, d.id
        LIMIT 20`,
      [silentBefore],
    );
    const licences = await this.pool.query<{
      id: string;
      name: string;
      plan: string;
      valid_until_ms: string | bigint;
      total: string;
    }>(
      `SELECT o.id, o.name, l.plan, l.valid_until_ms, count(*) OVER () AS total
         FROM cloud_organizations o
         JOIN LATERAL (
           SELECT plan, valid_until_ms FROM cloud_licences cl
            WHERE cl.organization_id = o.id AND cl.revoked_at_ms IS NULL
            ORDER BY cl.valid_until_ms DESC LIMIT 1
         ) l ON true
        WHERE o.status = 'active' AND l.valid_until_ms < $1
        ORDER BY l.valid_until_ms, o.id
        LIMIT 20`,
      [licenceBefore],
    );
    const counts = await this.pool.query<{ locked: string; fresh: string; failed: string }>(
      `SELECT
         (SELECT count(*) FROM cloud_users WHERE locked_until_ms > $1) AS locked,
         (SELECT count(*) FROM cloud_organizations WHERE created_at_ms >= $2) AS fresh,
         (SELECT count(*) FROM platform_audit_log
           WHERE action = 'auth.login' AND outcome = 'denied' AND created_at_ms >= $3
             -- the first step of every normal sign-in (password accepted, code not typed yet)
             AND details_json NOT LIKE '%"code_required"%') AS failed`,
      [String(now), String(now - BigInt(params.newMs)), String(now - BigInt(params.failedMs))],
    );
    const c = counts.rows[0];
    return {
      silentDevicesCount: Number(silent.rows[0]?.total ?? 0),
      silentDevices: silent.rows.map((r) => ({
        organizationId: r.organization_id,
        organizationName: r.organization_name,
        storeName: r.store_name ?? '',
        deviceName: r.name,
        lastSeenAtMs: big(r.last_seen_at_ms),
      })),
      expiringLicencesCount: Number(licences.rows[0]?.total ?? 0),
      expiringLicences: licences.rows.map((r) => ({
        organizationId: r.id,
        organizationName: r.name,
        plan: r.plan,
        validUntilMs: big(r.valid_until_ms),
      })),
      lockedUsers: Number(c?.locked ?? 0),
      newOrganizations: Number(c?.fresh ?? 0),
      failedStaffLogins: Number(c?.failed ?? 0),
    };
  }

  async listOrganizations(params: {
    readonly search?: string;
    readonly limit: number;
    readonly offset: number;
  }): Promise<PlatformOrganizationListRow[]> {
    const limit = Math.min(Math.max(params.limit, 1), 200);
    const search = params.search?.trim() ?? '';
    const res = await this.pool.query<{
      id: string;
      name: string;
      status: string;
      created_at_ms: string | bigint;
      stores: string;
      users: string;
      active_devices: string;
      last_seen: string | bigint | null;
      licence_plan: string | null;
      licence_until: string | bigint | null;
    }>(
      `SELECT o.id, o.name, o.status, o.created_at_ms,
              (SELECT count(*) FROM cloud_stores s
                WHERE s.organization_id = o.id AND s.is_active = true) AS stores,
              (SELECT count(*) FROM cloud_users u WHERE u.organization_id = o.id) AS users,
              (SELECT count(*) FROM cloud_devices d
                WHERE d.organization_id = o.id AND d.status = 'active') AS active_devices,
              (SELECT max(d.last_seen_at_ms) FROM cloud_devices d
                WHERE d.organization_id = o.id) AS last_seen,
              l.plan AS licence_plan, l.valid_until_ms AS licence_until
         FROM cloud_organizations o
         LEFT JOIN LATERAL (
           SELECT plan, valid_until_ms FROM cloud_licences cl
            WHERE cl.organization_id = o.id AND cl.revoked_at_ms IS NULL
            ORDER BY cl.valid_until_ms DESC LIMIT 1
         ) l ON true
        WHERE ($1 = '' OR lower(o.name) LIKE $2 ESCAPE '\\' OR o.id::text = $1)
        ORDER BY o.created_at_ms DESC, o.id
        LIMIT $3 OFFSET $4`,
      [search.toLowerCase(), likePattern(search), limit, Math.max(params.offset, 0)],
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      createdAtMs: big(r.created_at_ms),
      stores: Number(r.stores),
      users: Number(r.users),
      activeDevices: Number(r.active_devices),
      lastDeviceSeenAtMs: bigOrNull(r.last_seen),
      licencePlan: r.licence_plan,
      licenceValidUntilMs: bigOrNull(r.licence_until),
    }));
  }

  async getOrganization(
    organizationId: UuidV7,
  ): Promise<{ id: string; name: string; status: string; createdAtMs: bigint } | null> {
    const res = await this.pool.query<{
      id: string;
      name: string;
      status: string;
      created_at_ms: string | bigint;
    }>('SELECT id, name, status, created_at_ms FROM cloud_organizations WHERE id = $1 LIMIT 1', [
      organizationId,
    ]);
    const r = res.rows[0];
    return r
      ? { id: r.id, name: r.name, status: r.status, createdAtMs: big(r.created_at_ms) }
      : null;
  }

  /**
   * Blocks or unblocks an organization. Blocking also revokes every cabinet refresh token of the
   * organization, so open cabinets stop within one access-token lifetime; sign-in is already
   * refused for a non-active organization (`auth_lookup_login`), and the API refuses its devices.
   * Returns the previous status, or `null` when the organization does not exist.
   */
  async setOrganizationStatus(
    organizationId: UuidV7,
    status: PlatformOrganizationStatus,
    nowMs: UnixMs,
  ): Promise<string | null> {
    return inTransaction(this.pool, async (client) => {
      const cur = await client.query<{ status: string }>(
        'SELECT status FROM cloud_organizations WHERE id = $1 FOR UPDATE',
        [organizationId],
      );
      const row = cur.rows[0];
      if (!row) return null;
      await client.query(
        'UPDATE cloud_organizations SET status = $2, updated_at_ms = $3 WHERE id = $1',
        [organizationId, status, String(nowMs)],
      );
      if (status === 'blocked') {
        await client.query(
          `UPDATE cloud_refresh_tokens SET revoked_at_ms = $2, updated_at_ms = $2
            WHERE organization_id = $1 AND revoked_at_ms IS NULL`,
          [organizationId, String(nowMs)],
        );
      }
      return row.status;
    });
  }

  async listStores(organizationId: UuidV7): Promise<PlatformStoreRow[]> {
    const res = await this.pool.query<{
      id: string;
      name: string;
      code: string;
      is_active: boolean;
      created_at_ms: string | bigint;
    }>(
      `SELECT id, name, code, is_active, created_at_ms FROM cloud_stores
        WHERE organization_id = $1 ORDER BY created_at_ms, id`,
      [organizationId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      code: r.code,
      isActive: r.is_active,
      createdAtMs: big(r.created_at_ms),
    }));
  }

  async listDevices(organizationId: UuidV7): Promise<PlatformDeviceRow[]> {
    const res = await this.pool.query<{
      id: string;
      store_id: string;
      device_id: string;
      name: string;
      platform: string;
      app_version: string;
      status: string;
      last_seen_at_ms: string | bigint;
    }>(
      `SELECT id, store_id, device_id, name, platform, app_version, status, last_seen_at_ms
         FROM cloud_devices WHERE organization_id = $1 ORDER BY last_seen_at_ms DESC, id LIMIT 500`,
      [organizationId],
    );
    return res.rows.map((r) => ({
      id: r.id,
      storeId: r.store_id,
      deviceId: r.device_id,
      name: r.name,
      platform: r.platform,
      appVersion: r.app_version,
      status: r.status,
      lastSeenAtMs: big(r.last_seen_at_ms),
    }));
  }

  /**
   * Blocks or unblocks one device (`active` <-> `blocked`). A revoked device stays revoked: it has
   * to be paired again. Returns the previous status, or `null` when nothing matched.
   */
  async setDeviceStatus(
    organizationId: UuidV7,
    deviceRowId: UuidV7,
    status: 'active' | 'blocked',
    nowMs: UnixMs,
  ): Promise<string | null> {
    return inTransaction(this.pool, async (client) => {
      const cur = await client.query<{ status: string }>(
        'SELECT status FROM cloud_devices WHERE organization_id = $1 AND id = $2 FOR UPDATE',
        [organizationId, deviceRowId],
      );
      const row = cur.rows[0];
      if (!row || row.status === 'revoked') return null;
      await client.query(
        'UPDATE cloud_devices SET status = $3, updated_at_ms = $4 WHERE organization_id = $1 AND id = $2',
        [organizationId, deviceRowId, status, String(nowMs)],
      );
      return row.status;
    });
  }

  // ---------------------------------------------------------------- cabinet users

  /** Cabinet users of one organization, or (without `organizationId`) across all of them. */
  async listUsers(params: {
    readonly organizationId?: UuidV7;
    readonly search?: string;
    readonly limit: number;
    readonly offset: number;
    readonly nowMs: UnixMs;
  }): Promise<PlatformUserRow[]> {
    const limit = Math.min(Math.max(params.limit, 1), 200);
    const search = params.search?.trim() ?? '';
    const res = await this.pool.query<{
      id: string;
      organization_id: string;
      organization_name: string;
      username: string;
      login: string | null;
      role: string;
      status: string;
      locked_until_ms: string | bigint | null;
      created_at_ms: string | bigint;
      active_sessions: string;
      last_session_at_ms: string | bigint | null;
    }>(
      `SELECT u.id, u.organization_id, o.name AS organization_name, u.username, i.login, u.role,
              u.status, u.locked_until_ms, u.created_at_ms,
              coalesce(s.active_sessions, 0)::text AS active_sessions, s.last_session_at_ms
         FROM cloud_users u
         JOIN cloud_organizations o ON o.id = u.organization_id
         LEFT JOIN cloud_login_identities i
           ON i.user_id = u.id::text AND i.org_id = u.organization_id::text
         LEFT JOIN LATERAL (
           SELECT count(*) AS active_sessions, max(t.created_at_ms) AS last_session_at_ms
             FROM cloud_refresh_tokens t
            WHERE t.organization_id = u.organization_id AND t.user_id = u.id::text
              AND t.revoked_at_ms IS NULL AND t.expires_at_ms > $6
         ) s ON true
        WHERE ($1::uuid IS NULL OR u.organization_id = $1)
          AND ($2 = '' OR lower(u.username) LIKE $3 ESCAPE '\\' OR i.login LIKE $3 ESCAPE '\\')
        ORDER BY o.name, u.username, u.id
        LIMIT $4 OFFSET $5`,
      [
        params.organizationId ?? null,
        search.toLowerCase(),
        likePattern(search),
        limit,
        Math.max(params.offset, 0),
        String(params.nowMs),
      ],
    );
    return res.rows.map((r) => ({
      id: r.id,
      organizationId: r.organization_id,
      organizationName: r.organization_name,
      username: r.username,
      login: r.login,
      role: r.role,
      status: r.status,
      lockedUntilMs: bigOrNull(r.locked_until_ms),
      createdAtMs: big(r.created_at_ms),
      activeSessions: Number(r.active_sessions),
      lastSessionAtMs: bigOrNull(r.last_session_at_ms),
    }));
  }

  /**
   * Ends every cabinet sign-in of one user: they sign in again with their password. The account
   * itself is untouched. Returns how many sign-ins were ended, or `null` when there is no such user.
   */
  async revokeUserSessions(
    organizationId: UuidV7,
    userId: UuidV7,
    nowMs: UnixMs,
  ): Promise<number | null> {
    return inTransaction(this.pool, async (client) => {
      const cur = await client.query(
        'SELECT 1 FROM cloud_users WHERE organization_id = $1 AND id = $2',
        [organizationId, userId],
      );
      if ((cur.rowCount ?? 0) === 0) return null;
      const res = await client.query(
        `UPDATE cloud_refresh_tokens SET revoked_at_ms = $3, updated_at_ms = $3
          WHERE organization_id = $1 AND user_id = $2 AND revoked_at_ms IS NULL
            AND expires_at_ms > $3`,
        [organizationId, userId, String(nowMs)],
      );
      return res.rowCount ?? 0;
    });
  }

  async getUser(
    organizationId: UuidV7,
    userId: UuidV7,
  ): Promise<{ id: string; username: string; role: string; status: string } | null> {
    const res = await this.pool.query<{
      id: string;
      username: string;
      role: string;
      status: string;
    }>(
      'SELECT id, username, role, status FROM cloud_users WHERE organization_id = $1 AND id = $2',
      [organizationId, userId],
    );
    return res.rows[0] ?? null;
  }

  /** The oldest active owner: the identity a superadmin enters the organization as. */
  async getActiveOwner(organizationId: UuidV7): Promise<{ id: UuidV7; username: string } | null> {
    const res = await this.pool.query<{ id: string; username: string }>(
      `SELECT id, username FROM cloud_users
        WHERE organization_id = $1 AND role = 'owner' AND status = 'active'
        ORDER BY created_at_ms, id LIMIT 1`,
      [organizationId],
    );
    const r = res.rows[0];
    return r ? { id: parseUuidV7(r.id), username: r.username } : null;
  }

  /**
   * Blocks or unblocks a cabinet user. Blocking revokes the user's refresh tokens; unblocking also
   * clears a lockout. Returns the previous status, or `null` when the user does not exist.
   */
  async setUserStatus(
    organizationId: UuidV7,
    userId: UuidV7,
    status: 'active' | 'blocked',
    nowMs: UnixMs,
  ): Promise<string | null> {
    return inTransaction(this.pool, async (client) => {
      const cur = await client.query<{ status: string }>(
        'SELECT status FROM cloud_users WHERE organization_id = $1 AND id = $2 FOR UPDATE',
        [organizationId, userId],
      );
      const row = cur.rows[0];
      if (!row) return null;
      await client.query(
        `UPDATE cloud_users
            SET status = $3, failed_login_attempts = 0, locked_until_ms = NULL, updated_at_ms = $4
          WHERE organization_id = $1 AND id = $2`,
        [organizationId, userId, status, String(nowMs)],
      );
      if (status === 'blocked') {
        await client.query(
          `UPDATE cloud_refresh_tokens SET revoked_at_ms = $3, updated_at_ms = $3
            WHERE organization_id = $1 AND user_id = $2 AND revoked_at_ms IS NULL`,
          [organizationId, userId, String(nowMs)],
        );
      }
      return row.status;
    });
  }

  /**
   * Replaces a cabinet user's password hash, clears the lockout and revokes every refresh token of
   * that user (all browsers are signed out). Returns false when the user has no login identity.
   */
  async resetUserPassword(
    organizationId: UuidV7,
    userId: UuidV7,
    passwordHash: string,
    nowMs: UnixMs,
  ): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const res = await client.query(
        `UPDATE cloud_login_identities SET password_hash = $3, updated_at_ms = $4
          WHERE org_id = $1 AND user_id = $2`,
        [organizationId, userId, passwordHash, String(nowMs)],
      );
      if ((res.rowCount ?? 0) === 0) return false;
      await client.query(
        `UPDATE cloud_users SET failed_login_attempts = 0, locked_until_ms = NULL, updated_at_ms = $3
          WHERE organization_id = $1 AND id = $2`,
        [organizationId, userId, String(nowMs)],
      );
      await client.query(
        `UPDATE cloud_refresh_tokens SET revoked_at_ms = $3, updated_at_ms = $3
          WHERE organization_id = $1 AND user_id = $2 AND revoked_at_ms IS NULL`,
        [organizationId, userId, String(nowMs)],
      );
      return true;
    });
  }

  /** True when a cabinet login is already taken (logins are global across organizations). */
  async isLoginTaken(login: string): Promise<boolean> {
    const res = await this.pool.query('SELECT 1 FROM cloud_login_identities WHERE login = $1', [
      login,
    ]);
    return (res.rowCount ?? 0) > 0;
  }
}
