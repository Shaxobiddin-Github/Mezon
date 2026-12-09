import {
  DomainError,
  type UnixMs,
  type UuidV7,
  normalizeCloudLogin,
  parseUuidV7,
} from '@mezon/domain';
import { and, eq, isNull } from 'drizzle-orm';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';
import { cloudRefreshTokens, cloudUsers } from './schema/tables.js';

export interface CloudLoginLookupResult {
  readonly userId: UuidV7;
  readonly organizationId: UuidV7;
  readonly passwordHash: string;
  readonly userStatus: 'active' | 'blocked';
  readonly userRole: 'owner' | 'manager';
  readonly userName: string;
  readonly failedLoginAttempts: number;
  readonly lockedUntilMs: bigint | null;
}

export type CloudUserRole = 'owner' | 'manager' | 'cashier';

const CLOUD_USER_ROLES: readonly CloudUserRole[] = ['owner', 'manager', 'cashier'];

/** Result of a successful refresh rotation: identity is re-read from the DB, never trusted from the token. */
export interface CloudRefreshRotationResult {
  readonly userId: UuidV7;
  readonly role: CloudUserRole;
  readonly userName: string;
}

export class CloudAuthStore {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Pre-auth lookup using SECURITY DEFINER function `auth_lookup_login`.
   * mezon_app role cannot directly query cloud_login_identities (C1 requirement).
   */
  async lookupLogin(login: string): Promise<CloudLoginLookupResult | null> {
    const cleanLogin = normalizeCloudLogin(login);
    const res = await this.pool.query<{
      user_id: string;
      organization_id: string;
      password_hash: string;
      user_status: string;
      user_role: string;
      user_name: string;
      failed_login_attempts: number;
      locked_until_ms: string | number | bigint | null;
    }>(
      `SELECT user_id, organization_id, password_hash, user_status, user_role, user_name, failed_login_attempts, locked_until_ms
       FROM auth_lookup_login($1)
       LIMIT 1`,
      [cleanLogin],
    );

    if (res.rows.length === 0) {
      return null;
    }

    const row = res.rows[0];
    return {
      userId: parseUuidV7(row.user_id),
      organizationId: parseUuidV7(row.organization_id),
      passwordHash: row.password_hash,
      userStatus: row.user_status as 'active' | 'blocked',
      userRole: row.user_role as 'owner' | 'manager',
      userName: row.user_name,
      failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
      lockedUntilMs:
        row.locked_until_ms !== null && row.locked_until_ms !== undefined
          ? BigInt(row.locked_until_ms)
          : null,
    };
  }

  async recordLoginFailure(params: {
    readonly organizationId: UuidV7;
    readonly userId: UuidV7;
    readonly attempts: number;
    readonly lockedUntilMs: UnixMs | null;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await withPgTenantContext(this.pool, params.organizationId, async (tx) => {
      await tx
        .update(cloudUsers)
        .set({
          failedLoginAttempts: params.attempts,
          lockedUntilMs: params.lockedUntilMs !== null ? BigInt(params.lockedUntilMs) : null,
          updatedAtMs: params.nowMs,
        })
        .where(eq(cloudUsers.id, params.userId));
    });
  }

  async resetLoginFailure(params: {
    readonly organizationId: UuidV7;
    readonly userId: UuidV7;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await withPgTenantContext(this.pool, params.organizationId, async (tx) => {
      await tx
        .update(cloudUsers)
        .set({
          failedLoginAttempts: 0,
          lockedUntilMs: null,
          updatedAtMs: params.nowMs,
        })
        .where(eq(cloudUsers.id, params.userId));
    });
  }

  async saveRefreshToken(params: {
    readonly organizationId: UuidV7;
    readonly tokenId: UuidV7;
    readonly userId: UuidV7;
    readonly tokenHash: string;
    readonly expiresAtMs: UnixMs;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await withPgTenantContext(this.pool, params.organizationId, async (tx) => {
      await tx.insert(cloudRefreshTokens).values({
        id: params.tokenId,
        organizationId: params.organizationId,
        userId: params.userId,
        tokenHash: params.tokenHash,
        expiresAtMs: BigInt(params.expiresAtMs),
        revokedAtMs: null,
        createdAtMs: params.nowMs,
        updatedAtMs: params.nowMs,
      });
    });
  }

  /**
   * C2 Rotating refresh token with reuse detection under RLS.
   */
  async rotateRefreshToken(params: {
    readonly organizationId: UuidV7;
    readonly oldTokenHash: string;
    readonly newTokenId: UuidV7;
    readonly newTokenHash: string;
    readonly newExpiresAtMs: UnixMs;
    readonly nowMs: UnixMs;
    /** Roles allowed to refresh on this channel; others are rejected and their token family revoked. */
    readonly allowedRoles?: readonly CloudUserRole[];
  }): Promise<CloudRefreshRotationResult> {
    const outcome = await withPgTenantContext(this.pool, params.organizationId, async (tx) => {
      const rows = await tx
        .select()
        .from(cloudRefreshTokens)
        .where(eq(cloudRefreshTokens.tokenHash, params.oldTokenHash))
        .limit(1);

      if (rows.length === 0) {
        throw new DomainError('AUTH_UNAUTHORIZED', 'Invalid refresh token');
      }

      const existing = rows[0];

      // Token reuse detection! If already revoked, invalidate ALL sessions for this user!
      // We must COMMIT this revocation before throwing, so the security wipe persists!
      if (existing.revokedAtMs !== null) {
        await tx
          .update(cloudRefreshTokens)
          .set({
            revokedAtMs: BigInt(params.nowMs),
            updatedAtMs: params.nowMs,
          })
          .where(
            and(
              eq(cloudRefreshTokens.userId, existing.userId),
              isNull(cloudRefreshTokens.revokedAtMs),
            ),
          );

        return { outcome: 'reuse' as const };
      }

      if (BigInt(existing.expiresAtMs) < BigInt(params.nowMs)) {
        throw new DomainError('AUTH_UNAUTHORIZED', 'Refresh token expired');
      }

      // S1: role, status and name come from the user row, never from the token or a default.
      const users = await tx
        .select({ role: cloudUsers.role, status: cloudUsers.status, username: cloudUsers.username })
        .from(cloudUsers)
        .where(eq(cloudUsers.id, parseUuidV7(existing.userId)))
        .limit(1);
      const user = users[0];
      const role = CLOUD_USER_ROLES.find((r) => r === user?.role);
      const revokeAllForUser = async () => {
        await tx
          .update(cloudRefreshTokens)
          .set({ revokedAtMs: BigInt(params.nowMs), updatedAtMs: params.nowMs })
          .where(
            and(
              eq(cloudRefreshTokens.userId, existing.userId),
              isNull(cloudRefreshTokens.revokedAtMs),
            ),
          );
      };
      if (user === undefined || role === undefined || user.status !== 'active') {
        await revokeAllForUser();
        return { outcome: 'inactive' as const };
      }
      if (params.allowedRoles !== undefined && !params.allowedRoles.includes(role)) {
        await revokeAllForUser();
        return { outcome: 'forbidden' as const };
      }

      // Mark old token revoked
      await tx
        .update(cloudRefreshTokens)
        .set({
          revokedAtMs: BigInt(params.nowMs),
          updatedAtMs: params.nowMs,
        })
        .where(eq(cloudRefreshTokens.id, existing.id));

      // Issue new token
      await tx.insert(cloudRefreshTokens).values({
        id: params.newTokenId,
        organizationId: params.organizationId,
        userId: existing.userId,
        tokenHash: params.newTokenHash,
        expiresAtMs: BigInt(params.newExpiresAtMs),
        revokedAtMs: null,
        createdAtMs: params.nowMs,
        updatedAtMs: params.nowMs,
      });

      return {
        outcome: 'ok' as const,
        result: { userId: parseUuidV7(existing.userId), role, userName: user.username },
      };
    });

    // Revocations above are committed before these throws, so the security wipe persists.
    switch (outcome.outcome) {
      case 'reuse':
        throw new DomainError(
          'AUTH_UNAUTHORIZED',
          'Refresh token reuse detected — all user sessions revoked',
        );
      case 'inactive':
        throw new DomainError('AUTH_UNAUTHORIZED', 'User account is not active');
      case 'forbidden':
        throw new DomainError('AUTH_FORBIDDEN', 'Role is not allowed on this channel');
      case 'ok':
        return outcome.result;
    }
  }

  async revokeRefreshToken(params: {
    readonly organizationId: UuidV7;
    readonly tokenHash: string;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await withPgTenantContext(this.pool, params.organizationId, async (tx) => {
      await tx
        .update(cloudRefreshTokens)
        .set({
          revokedAtMs: BigInt(params.nowMs),
          updatedAtMs: params.nowMs,
        })
        .where(eq(cloudRefreshTokens.tokenHash, params.tokenHash));
    });
  }

  /**
   * The stored hash of a signed-in user, to check the CURRENT password before a change. Goes
   * through the SECURITY DEFINER function `auth_user_password_hash`: mezon_app has no rights on
   * cloud_login_identities, and the function refuses any organization but the tenant context's.
   */
  async getPasswordHash(params: {
    readonly organizationId: UuidV7;
    readonly userId: UuidV7;
  }): Promise<string | null> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      const res = await client.query<{ hash: string | null }>(
        'SELECT auth_user_password_hash($1, $2) AS hash',
        [params.organizationId, params.userId],
      );
      return res.rows[0]?.hash ?? null;
    });
  }

  /**
   * Replaces the password hash and, in the same transaction, signs the user out everywhere: every
   * refresh token of the user is ended (a thief who had the old password loses the session too)
   * and one new token is stored for the browser that made the change. The failed-login counter is
   * cleared. Returns false when the user has no login identity.
   */
  async changePassword(params: {
    readonly organizationId: UuidV7;
    readonly userId: UuidV7;
    readonly newPasswordHash: string;
    readonly newTokenId: UuidV7;
    readonly newTokenHash: string;
    readonly newTokenExpiresAtMs: UnixMs;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    return withPgTenantContext(this.pool, params.organizationId, async (tx, client) => {
      const res = await client.query<{ changed: boolean }>(
        'SELECT auth_change_password($1, $2, $3, $4) AS changed',
        [params.organizationId, params.userId, params.newPasswordHash, String(params.nowMs)],
      );
      if (res.rows[0]?.changed !== true) return false;
      // Expired, not revoked: a revoked token that comes back counts as token theft and
      // `rotateRefreshToken` then signs the user out everywhere, which would also end the session
      // of the browser that has just changed the password as soon as an old tab woke up.
      await tx
        .update(cloudRefreshTokens)
        .set({ expiresAtMs: 0n, updatedAtMs: params.nowMs })
        .where(
          and(eq(cloudRefreshTokens.userId, params.userId), isNull(cloudRefreshTokens.revokedAtMs)),
        );
      await tx.insert(cloudRefreshTokens).values({
        id: params.newTokenId,
        organizationId: params.organizationId,
        userId: params.userId,
        tokenHash: params.newTokenHash,
        expiresAtMs: BigInt(params.newTokenExpiresAtMs),
        revokedAtMs: null,
        createdAtMs: params.nowMs,
        updatedAtMs: params.nowMs,
      });
      await tx
        .update(cloudUsers)
        .set({ failedLoginAttempts: 0, lockedUntilMs: null, updatedAtMs: params.nowMs })
        .where(eq(cloudUsers.id, params.userId));
      return true;
    });
  }
}
