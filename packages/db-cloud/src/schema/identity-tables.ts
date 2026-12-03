import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgInt, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Phase 0 unified account (`LOCAL`, no tenant). One person = one row in `accounts`, keyed by an
 * internal id; the phone number is a changeable attribute. Roles hang off the account as
 * memberships. These tables belong to the platform, not to an organization, so they are isolated
 * by account instead: `mezon_app` sees a row only inside `withPgAccountContext` (RLS on
 * `mezon_current_account_id()`, added by hand in the migration). The two lookups that happen
 * before anyone is signed in (account by phone, session by token hash) go through SECURITY
 * DEFINER functions.
 */
export const accounts = cloudSchemaRegistry.defineTable(
  { name: 'accounts', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    /** E.164, unique among accounts that are not archived. */
    phone: text('phone').notNull(),
    displayName: text('display_name'),
    locale: text('locale').notNull().default('uz-Latn'),
    status: text('status').notNull().default('active'),
    lastLoginAtMs: pgBigint('last_login_at_ms'),
    blockedUntilMs: pgBigint('blocked_until_ms'),
    blockReason: text('block_reason'),
  }),
  (self) => [
    uniqueIndex('uidx_accounts_phone')
      .on(self.phone)
      .where(sql`${self.status} <> 'archived'`),
    check('chk_accounts_phone', sql`${self.phone} ~ '^\\+[1-9][0-9]{9,14}$'`),
    check('chk_accounts_locale', sql`${self.locale} IN ('uz-Latn', 'uz-Cyrl', 'ru')`),
    check('chk_accounts_status', sql`${self.status} IN ('active', 'blocked', 'archived')`),
  ],
);

/** Every number an account has had; a reassigned number must not open the old owner's data. */
export const accountPhoneHistory = cloudSchemaRegistry.defineTable(
  { name: 'account_phone_history', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    phone: text('phone').notNull(),
    fromMs: pgBigint('from_ms').notNull(),
    toMs: pgBigint('to_ms'),
  }),
  (self) => [index('idx_account_phone_history_account').on(self.accountId, self.fromMs)],
);

/**
 * One-time codes. Only a keyed hash of the code is stored. Rows are pre-auth by nature (nobody is
 * signed in yet), so `mezon_app` reads them without an account context; they are short-lived and
 * purged by the retention job.
 */
export const accountLoginCodes = cloudSchemaRegistry.defineTable(
  { name: 'account_login_codes', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    phone: text('phone').notNull(),
    purpose: text('purpose').notNull(),
    codeHash: text('code_hash').notNull(),
    channel: text('channel').notNull(),
    deviceId: text('device_id').notNull(),
    ip: text('ip').notNull(),
    expiresAtMs: pgBigint('expires_at_ms').notNull(),
    failedAttempts: pgInt('failed_attempts').notNull().default(0),
    consumedAtMs: pgBigint('consumed_at_ms'),
    /** Set for a phone change: the account that asked. */
    accountId: pgUuidV7('account_id'),
  }),
  (self) => [
    index('idx_account_login_codes_phone').on(self.phone, self.createdAtMs),
    index('idx_account_login_codes_device').on(self.deviceId, self.createdAtMs),
    index('idx_account_login_codes_ip').on(self.ip, self.createdAtMs),
    check(
      'chk_account_login_codes_purpose',
      sql`${self.purpose} IN ('login', 'phone_change_old', 'phone_change_new')`,
    ),
    check('chk_account_login_codes_channel', sql`${self.channel} IN ('sms', 'telegram', 'test')`),
    check('chk_account_login_codes_attempts', sql`${self.failedAttempts} >= 0`),
  ],
);

/** One row per signed-in device. The refresh secret rotates; only its hash is stored. */
export const accountSessions = cloudSchemaRegistry.defineTable(
  { name: 'account_sessions', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    /** Hash of the secret just replaced: seeing it again means the token was stolen. */
    prevTokenHash: text('prev_token_hash'),
    platform: text('platform').notNull(),
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name'),
    ip: text('ip').notNull(),
    userAgent: text('user_agent').notNull(),
    expiresAtMs: pgBigint('expires_at_ms').notNull(),
    lastSeenAtMs: pgBigint('last_seen_at_ms').notNull(),
    revokedAtMs: pgBigint('revoked_at_ms'),
    activeMembershipId: pgUuidV7('active_membership_id'),
    /** When the second factor was last passed in this session; null = phone code only. */
    secondFactorAtMs: pgBigint('second_factor_at_ms'),
    /** Dangerous actions are allowed until this moment (step-up). */
    elevatedUntilMs: pgBigint('elevated_until_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_account_sessions_hash').on(self.tokenHash),
    index('idx_account_sessions_prev_hash').on(self.prevTokenHash),
    index('idx_account_sessions_account').on(self.accountId, self.revokedAtMs),
    check(
      'chk_account_sessions_platform',
      sql`${self.platform} IN ('web', 'android', 'ios', 'pos')`,
    ),
  ],
);

/** Authenticator app (TOTP) of an account; mandatory for owners and platform staff. */
export const accountSecondFactors = cloudSchemaRegistry.defineTable(
  { name: 'account_second_factors', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    /** AES-256-GCM envelope of the TOTP secret. */
    secretEnc: text('secret_enc').notNull(),
    /** Last accepted time step: a code is never accepted twice. */
    lastStep: pgBigint('last_step')
      .notNull()
      .default(sql`0`),
    /** Null until the first correct code proves the app was set up. */
    confirmedAtMs: pgBigint('confirmed_at_ms'),
    /** JSON array of hashes of unused recovery codes. */
    recoveryHashesJson: text('recovery_hashes_json').notNull().default('[]'),
  }),
  (self) => [uniqueIndex('uidx_account_second_factors_account').on(self.accountId)],
);

/**
 * A role of an account. `organization_id` is set for organization roles, `region_id` for roles
 * limited to a region (driver, region manager). The legacy columns tie a membership to the
 * `cloud_users` / hub user it was migrated from, so the migration can be re-run and rolled back.
 */
export const accountMemberships = cloudSchemaRegistry.defineTable(
  { name: 'account_memberships', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('active'),
    organizationId: pgUuidV7('organization_id'),
    branchId: pgUuidV7('branch_id'),
    regionId: pgUuidV7('region_id'),
    /** JSON array of role keys from the roles constructor. */
    roleKeysJson: text('role_keys_json').notNull().default('[]'),
    legacyCloudUserId: text('legacy_cloud_user_id'),
    legacyHubUserId: text('legacy_hub_user_id'),
    lastUsedAtMs: pgBigint('last_used_at_ms'),
    /** Existing owners may postpone second-factor enrolment until this moment. */
    secondFactorGraceUntilMs: pgBigint('second_factor_grace_until_ms'),
  }),
  (self) => [
    index('idx_account_memberships_account').on(self.accountId),
    index('idx_account_memberships_org').on(self.organizationId, self.kind),
    uniqueIndex('uidx_account_memberships_scope').on(
      self.accountId,
      self.kind,
      sql`coalesce(${self.organizationId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${self.branchId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${self.regionId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    uniqueIndex('uidx_account_memberships_legacy_cloud')
      .on(self.organizationId, self.legacyCloudUserId)
      .where(sql`${self.legacyCloudUserId} IS NOT NULL`),
    check(
      'chk_account_memberships_kind',
      sql`${self.kind} IN ('customer', 'org_owner', 'branch_manager', 'org_staff', 'org_courier', 'driver', 'fleet_owner', 'platform_staff')`,
    ),
    check(
      'chk_account_memberships_status',
      sql`${self.status} IN ('application', 'in_review', 'active', 'suspended', 'blocked')`,
    ),
    check(
      'chk_account_memberships_org_kinds',
      sql`(${self.kind} IN ('org_owner', 'branch_manager', 'org_staff', 'org_courier')) = (${self.organizationId} IS NOT NULL)`,
    ),
  ],
);

/**
 * Region tree: country → province (viloyat) → district (tuman, shahar) → locality (mahalla,
 * qishloq). Tariffs, module flags and staff scope hang off a region. Everyone may read it.
 */
export const platformRegions = cloudSchemaRegistry.defineTable(
  { name: 'platform_regions', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    parentId: pgUuidV7('parent_id'),
    kind: text('kind').notNull(),
    code: text('code').notNull(),
    /** JSON object: {"uz-Latn": "...", "uz-Cyrl": "...", "ru": "..."}. */
    nameJson: text('name_json').notNull(),
    status: text('status').notNull().default('draft'),
    timezone: text('timezone').notNull().default('Asia/Tashkent'),
  }),
  (self) => [
    uniqueIndex('uidx_platform_regions_code').on(self.code),
    index('idx_platform_regions_parent').on(self.parentId),
    check(
      'chk_platform_regions_kind',
      sql`${self.kind} IN ('country', 'province', 'district', 'locality')`,
    ),
    check(
      'chk_platform_regions_status',
      sql`${self.status} IN ('draft', 'test', 'open', 'paused')`,
    ),
    check(
      'chk_platform_regions_root',
      sql`(${self.kind} = 'country') = (${self.parentId} IS NULL)`,
    ),
  ],
);
