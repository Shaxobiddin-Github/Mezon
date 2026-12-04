import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgInt } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Platform superadmins (`LOCAL`, no tenant). These tables belong to the platform, not to any
 * organization: the runtime role `mezon_app` has no privilege on them at all. Only the separate
 * `mezon_platform` role (its own connection pool, see `PlatformStore`) can read or write them.
 */
export const platformAdmins = cloudSchemaRegistry.defineTable(
  { name: 'platform_admins', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    login: text('login').notNull(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    /** AES-256-GCM envelope of the TOTP secret (key derived from PLATFORM_JWT_SECRET). */
    totpSecretEnc: text('totp_secret_enc').notNull(),
    /** Last accepted TOTP time step: a code is never accepted twice. */
    totpLastStep: pgBigint('totp_last_step')
      .notNull()
      .default(sql`0`),
    status: text('status').notNull().default('active'),
    /** What this staff member may do: everything, support-desk work only, or read only. */
    role: text('role').notNull().default('superadmin'),
    failedLoginAttempts: pgInt('failed_login_attempts').notNull().default(0),
    lockedUntilMs: pgBigint('locked_until_ms'),
    lastLoginAtMs: pgBigint('last_login_at_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_platform_admins_login').on(self.login),
    check('chk_platform_admins_login_normalized', sql`${self.login} = lower(trim(${self.login}))`),
    check('chk_platform_admins_status', sql`${self.status} IN ('active', 'disabled')`),
    check('chk_platform_admins_role', sql`${self.role} IN ('superadmin', 'support', 'viewer')`),
  ],
);

/** One row per signed-in superadmin browser. Short absolute lifetime; revoked on logout. */
export const platformSessions = cloudSchemaRegistry.defineTable(
  { name: 'platform_sessions', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    adminId: text('admin_id').notNull(),
    /** sha256 of the current refresh secret (rotated on every refresh). */
    tokenHash: text('token_hash').notNull(),
    /** Absolute end of the session: refreshing never moves it. */
    expiresAtMs: pgBigint('expires_at_ms').notNull(),
    revokedAtMs: pgBigint('revoked_at_ms'),
    /**
     * Until when the admin counts as freshly confirmed by an authenticator code. Dangerous actions
     * (blocking, entering an organization, money, passwords) need it to be in the future.
     */
    confirmedUntilMs: pgBigint('confirmed_until_ms'),
    ip: text('ip').notNull(),
    userAgent: text('user_agent').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_platform_sessions_hash').on(self.tokenHash),
    index('idx_platform_sessions_admin').on(self.adminId),
  ],
);

/**
 * Append-only journal of everything a superadmin does (and of failed sign-ins). `mezon_platform`
 * has SELECT and INSERT only, and a trigger refuses UPDATE / DELETE for every role.
 */
export const platformAuditLog = cloudSchemaRegistry.defineTable(
  { name: 'platform_audit_log', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    adminId: text('admin_id'),
    adminLogin: text('admin_login').notNull(),
    action: text('action').notNull(),
    outcome: text('outcome').notNull(),
    targetOrgId: text('target_org_id'),
    targetType: text('target_type'),
    targetId: text('target_id'),
    ip: text('ip').notNull(),
    userAgent: text('user_agent').notNull(),
    /** Small JSON object with non-secret details (never passwords, tokens or codes). */
    detailsJson: text('details_json').notNull().default('{}'),
  }),
  (self) => [
    index('idx_platform_audit_created').on(self.createdAtMs),
    index('idx_platform_audit_org').on(self.targetOrgId, self.createdAtMs),
    check('chk_platform_audit_outcome', sql`${self.outcome} IN ('ok', 'denied', 'error')`),
  ],
);

/**
 * A staff member's working shift: pressed "started", pressed "finished", breaks in between. The
 * timesheet and the work report are read from these rows. Idle time is counted as it happens: a
 * request that comes after a long silence adds one mark and the length of that silence.
 */
export const platformShifts = cloudSchemaRegistry.defineTable(
  { name: 'platform_shifts', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    adminId: text('admin_id').notNull(),
    startedAtMs: pgBigint('started_at_ms').notNull(),
    endedAtMs: pgBigint('ended_at_ms'),
    /** Who closed the shift: the staff member, or a superadmin for someone who forgot to. */
    endedBy: text('ended_by'),
    /** Set while a break is running; the break is added to `breakTotalMs` when it ends. */
    breakStartedAtMs: pgBigint('break_started_at_ms'),
    breakTotalMs: pgBigint('break_total_ms')
      .notNull()
      .default(sql`0`),
    breakCount: pgInt('break_count').notNull().default(0),
    lastActivityAtMs: pgBigint('last_activity_at_ms').notNull(),
    idleMarks: pgInt('idle_marks').notNull().default(0),
    idleTotalMs: pgBigint('idle_total_ms')
      .notNull()
      .default(sql`0`),
  }),
  (self) => [
    index('idx_platform_shifts_started').on(self.startedAtMs),
    uniqueIndex('uidx_platform_shifts_open')
      .on(self.adminId)
      .where(sql`${self.endedAtMs} IS NULL`),
    check(
      'chk_platform_shifts_ended_by',
      sql`${self.endedBy} IS NULL OR ${self.endedBy} IN ('self', 'superadmin')`,
    ),
  ],
);
