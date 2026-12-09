import {
  type AccountDto,
  type AccountMeResponseDto,
  type AccountSessionDto,
  type ClientPlatform,
  type CodeChannel,
  type IdentityErrorCode,
  type MembershipDto,
  type PlatformLocale,
  type RequestLoginCodeResponseDto,
  SECOND_FACTOR_MEMBERSHIP_KINDS,
  type SelectMembershipResponseDto,
  type SessionTokensDto,
  type VerifyLoginCodeResponseDto,
} from '@mezon/contracts';
import type {
  IdentityAccountRow,
  IdentityMembershipRow,
  IdentitySessionRow,
  IdentityStore,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import type { LoginCodeSender } from './code-sender.js';
import type { IdentityPolicy } from './policy.js';
import type { AccountTokenService } from './tokens.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A refusal the client is meant to understand; anything else is a 500. */
export class IdentityError extends Error {
  constructor(
    readonly code: IdentityErrorCode | 'UNAUTHORIZED',
    readonly statusCode: number,
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = 'IdentityError';
  }
}

export interface AuthenticatedAccount {
  readonly account: IdentityAccountRow;
  readonly memberships: readonly IdentityMembershipRow[];
  readonly session: IdentitySessionRow;
}

export interface IdentityServiceDeps {
  readonly store: IdentityStore;
  readonly tokens: AccountTokenService;
  readonly sender: LoginCodeSender;
  /** Asked on every call: the numbers are settings and may change while the server runs. */
  readonly policy: () => Promise<IdentityPolicy>;
  /** The message text for a code: an editable template, so it is asked for on every send. */
  readonly loginCodeText: (params: {
    readonly code: string;
    readonly ttlSec: number;
    readonly locale: PlatformLocale;
  }) => Promise<string>;
  readonly idGen: { nextId(): UuidV7 };
  readonly clock: { nowMs(): UnixMs };
  /** Told about things worth counting; must not throw. Optional: sign-in works without it. */
  readonly onEvent?: (event: IdentityEvent) => void;
  /**
   * Legal consent hook, called once a sign-in has succeeded: records the document versions the
   * person accepted on the sign-in screen and says whether something is still unaccepted. Null
   * when the consent mechanism is off. Optional and must not throw: sign-in works without it.
   */
  readonly legalAtSignIn?: (input: {
    readonly account: IdentityAccountRow;
    readonly memberships: readonly IdentityMembershipRow[];
    readonly acceptedVersionIds: readonly string[];
    readonly sessionId: UuidV7;
    readonly platform: ClientPlatform;
    readonly ip: string;
    readonly userAgent: string;
  }) => Promise<{ readonly consentRequired: boolean } | null>;
}

export type IdentityEvent =
  | { readonly name: 'login_code.requested'; readonly channel: CodeChannel }
  | {
      readonly name: 'account.created' | 'account.signed_in';
      readonly accountId: string;
      readonly platform: ClientPlatform;
    };

function plus(nowMs: UnixMs, deltaMs: number): UnixMs {
  return unixMsFromBigInt(BigInt(nowMs) + BigInt(deltaMs));
}

function requiresSecondFactor(m: IdentityMembershipRow): boolean {
  return SECOND_FACTOR_MEMBERSHIP_KINDS.includes(m.kind);
}

export class IdentityService {
  constructor(private readonly deps: IdentityServiceDeps) {}

  async requestLoginCode(input: {
    readonly phone: string;
    readonly deviceId: string;
    readonly locale: PlatformLocale;
    readonly ip: string;
  }): Promise<RequestLoginCodeResponseDto> {
    const { store, tokens, sender, idGen, clock } = this.deps;
    const policy = await this.deps.policy();
    const nowMs = clock.nowMs();

    if (!policy.allowedPhonePrefixes.some((prefix) => input.phone.startsWith(prefix))) {
      throw new IdentityError('PHONE_NOT_ALLOWED', 400, 'This phone number cannot sign in');
    }

    const hourAgo = plus(nowMs, -HOUR_MS);
    const dayAgo = plus(nowMs, -DAY_MS);
    const [phoneHour, phoneDay, deviceHour, ipHour, totalDay] = await Promise.all([
      store.loginCodeStats({ sinceMs: hourAgo, phone: input.phone }),
      store.loginCodeStats({ sinceMs: dayAgo, phone: input.phone }),
      store.loginCodeStats({ sinceMs: hourAgo, deviceId: input.deviceId }),
      store.loginCodeStats({ sinceMs: hourAgo, ip: input.ip }),
      store.loginCodeStats({ sinceMs: dayAgo }),
    ]);

    if (phoneHour.latestAtMs !== null) {
      const waitMs = Number(phoneHour.latestAtMs) + policy.resendAfterSec * 1000 - Number(nowMs);
      if (waitMs > 0) {
        throw this.rateLimited(Math.ceil(waitMs / 1000));
      }
    }
    if (
      phoneHour.count >= policy.maxCodesPerPhonePerHour ||
      deviceHour.count >= policy.maxCodesPerDevicePerHour ||
      ipHour.count >= policy.maxCodesPerIpPerHour
    ) {
      throw this.rateLimited(HOUR_MS / 1000);
    }
    if (
      phoneDay.count >= policy.maxCodesPerPhonePerDay ||
      totalDay.count >= policy.maxCodesPerDayTotal
    ) {
      throw this.rateLimited(DAY_MS / 1000);
    }

    const challengeId = idGen.nextId();
    const code = tokens.generateCode(policy.codeLength);
    await store.createLoginCode({
      id: challengeId,
      phone: input.phone,
      purpose: 'login',
      codeHash: tokens.hashCode(challengeId, code),
      channel: sender.channel,
      deviceId: input.deviceId,
      ip: input.ip,
      expiresAtMs: plus(nowMs, policy.codeTtlSec * 1000),
      accountId: null,
      nowMs,
    });
    await sender.send({
      phone: input.phone,
      code,
      locale: input.locale,
      ttlSec: policy.codeTtlSec,
      text: await this.deps.loginCodeText({
        code,
        ttlSec: policy.codeTtlSec,
        locale: input.locale,
      }),
    });
    this.deps.onEvent?.({ name: 'login_code.requested', channel: sender.channel });

    return {
      challengeId,
      channel: sender.channel,
      codeLength: policy.codeLength,
      expiresInSec: policy.codeTtlSec,
      resendAfterSec: policy.resendAfterSec,
      ...(sender.channel === 'test' ? { testCode: code } : {}),
    };
  }

  async verifyLoginCode(input: {
    readonly challengeId: UuidV7;
    readonly code: string;
    readonly deviceId: string;
    readonly platform: ClientPlatform;
    readonly deviceName: string | null;
    readonly ip: string;
    readonly userAgent: string;
    readonly acceptedLegalVersionIds?: readonly string[];
  }): Promise<VerifyLoginCodeResponseDto> {
    const { store, tokens, idGen, clock } = this.deps;
    const policy = await this.deps.policy();
    const nowMs = clock.nowMs();

    const challenge = await store.getLoginCode(input.challengeId);
    // The code works only on the device that asked for it.
    if (!challenge || challenge.purpose !== 'login' || challenge.deviceId !== input.deviceId) {
      throw new IdentityError('CODE_INVALID', 400, 'Wrong code');
    }
    if (challenge.consumedAtMs !== null || challenge.expiresAtMs <= BigInt(nowMs)) {
      throw new IdentityError('CODE_EXPIRED', 400, 'The code has expired, request a new one');
    }
    if (challenge.failedAttempts >= policy.codeMaxAttempts) {
      throw new IdentityError('CODE_ATTEMPTS_EXCEEDED', 429, 'Too many wrong attempts');
    }
    if (!tokens.codeMatches(challenge.id, input.code, challenge.codeHash)) {
      const attempts = await store.recordLoginCodeFailure(challenge.id, nowMs);
      if (attempts >= policy.codeMaxAttempts) {
        throw new IdentityError('CODE_ATTEMPTS_EXCEEDED', 429, 'Too many wrong attempts');
      }
      throw new IdentityError('CODE_INVALID', 400, 'Wrong code');
    }
    if (!(await store.consumeLoginCode(challenge.id, nowMs))) {
      throw new IdentityError('CODE_EXPIRED', 400, 'The code has expired, request a new one');
    }

    let isNewAccount = false;
    let lookup = await store.findAccountByPhone(challenge.phone);
    if (!lookup) {
      const accountId = idGen.nextId();
      isNewAccount = await store.createAccountWithCustomer({
        accountId,
        membershipId: idGen.nextId(),
        phoneHistoryId: idGen.nextId(),
        phone: challenge.phone,
        locale: 'uz-Latn',
        nowMs,
      });
      // Lost a race with a parallel sign-in of the same phone: use the account that won.
      lookup = isNewAccount
        ? { accountId, status: 'active' }
        : await store.findAccountByPhone(challenge.phone);
    }
    if (!lookup) {
      throw new Error('Account vanished between create and lookup');
    }
    if (lookup.status !== 'active') {
      throw new IdentityError('ACCOUNT_BLOCKED', 403, 'This account is blocked');
    }

    const state = await store.getAccountState(lookup.accountId);
    if (!state) {
      throw new Error('Account row is not visible in its own context');
    }

    const usable = state.memberships.filter((m) => m.status === 'active');
    const last = [...usable].sort((a, b) =>
      (a.lastUsedAtMs ?? 0n) < (b.lastUsedAtMs ?? 0n) ? 1 : -1,
    )[0];
    // One plain role: go straight in. Several roles, or a role that needs the second factor:
    // the client shows the chooser and calls "select membership".
    const only = usable.length === 1 ? usable[0] : undefined;
    const autoSelected = only && !requiresSecondFactor(only) ? only : undefined;

    const sessionId = idGen.nextId();
    const refreshToken = tokens.generateRefreshToken();
    await store.createSession({
      sessionId,
      accountId: lookup.accountId,
      tokenHash: tokens.hashRefreshToken(refreshToken),
      platform: input.platform,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      ip: input.ip,
      userAgent: input.userAgent,
      expiresAtMs: plus(nowMs, policy.sessionTtlSec * 1000),
      activeMembershipId: autoSelected?.id ?? null,
      nowMs,
    });
    await store.recordLogin(lookup.accountId, nowMs);
    if (isNewAccount) {
      this.deps.onEvent?.({
        name: 'account.created',
        accountId: lookup.accountId,
        platform: input.platform,
      });
    }
    this.deps.onEvent?.({
      name: 'account.signed_in',
      accountId: lookup.accountId,
      platform: input.platform,
    });

    const legal = await this.deps.legalAtSignIn?.({
      account: state.account,
      memberships: state.memberships,
      acceptedVersionIds: input.acceptedLegalVersionIds ?? [],
      sessionId,
      platform: input.platform,
      ip: input.ip,
      userAgent: input.userAgent,
    });

    return {
      tokens: await this.issueTokens(lookup.accountId, sessionId, refreshToken, nowMs),
      account: this.toAccountDto(state.account),
      memberships: await this.toMembershipDtos(state.memberships),
      lastMembershipId: last?.lastUsedAtMs ? last.id : (autoSelected?.id ?? null),
      isNewAccount,
      ...(legal ? { legalConsentRequired: legal.consentRequired } : {}),
    };
  }

  /** Resolves an access token to a live session of an active account, or refuses. */
  async authenticate(accessToken: string): Promise<AuthenticatedAccount> {
    const { store, tokens, clock } = this.deps;
    const nowMs = clock.nowMs();
    const unauthorized = () => new IdentityError('UNAUTHORIZED', 401, 'Authentication required');

    let claims;
    try {
      claims = await tokens.verifyAccessToken(accessToken, Number(nowMs));
    } catch {
      throw unauthorized();
    }
    // The session row is checked on every request, so "close all sessions" works at once and
    // does not wait for access tokens to run out.
    const session = await store.getSession(claims.accountId, claims.sessionId);
    if (!session || session.revokedAtMs !== null || session.expiresAtMs <= BigInt(nowMs)) {
      throw unauthorized();
    }
    const state = await store.getAccountState(claims.accountId);
    if (!state) {
      throw unauthorized();
    }
    if (state.account.status !== 'active') {
      throw new IdentityError('ACCOUNT_BLOCKED', 403, 'This account is blocked');
    }
    return { account: state.account, memberships: state.memberships, session };
  }

  async refresh(input: {
    readonly refreshToken: string;
    readonly ip: string;
  }): Promise<SessionTokensDto> {
    const { store, tokens, clock } = this.deps;
    const policy = await this.deps.policy();
    const nowMs = clock.nowMs();
    const unauthorized = () => new IdentityError('UNAUTHORIZED', 401, 'Session is not valid');

    const currentHash = tokens.hashRefreshToken(input.refreshToken);
    const found = await store.findSessionByTokenHash(currentHash);
    if (!found) {
      throw unauthorized();
    }
    if (found.matched === 'previous') {
      // A secret that was already replaced came back: someone copied it. Close the session.
      await store.revokeSessions({
        accountId: found.accountId,
        onlySessionId: found.sessionId,
        nowMs,
      });
      throw unauthorized();
    }
    const nextToken = tokens.generateRefreshToken();
    const rotated = await store.rotateSession({
      accountId: found.accountId,
      sessionId: found.sessionId,
      currentTokenHash: currentHash,
      nextTokenHash: tokens.hashRefreshToken(nextToken),
      expiresAtMs: plus(nowMs, policy.sessionTtlSec * 1000),
      ip: input.ip,
      nowMs,
    });
    if (!rotated) {
      throw unauthorized();
    }
    return this.issueTokens(found.accountId, found.sessionId, nextToken, nowMs);
  }

  async logout(auth: AuthenticatedAccount): Promise<void> {
    await this.deps.store.revokeSessions({
      accountId: auth.account.id,
      onlySessionId: auth.session.id,
      nowMs: this.deps.clock.nowMs(),
    });
  }

  async me(auth: AuthenticatedAccount): Promise<AccountMeResponseDto> {
    return {
      account: this.toAccountDto(auth.account),
      memberships: await this.toMembershipDtos(auth.memberships),
      activeMembershipId: auth.session.activeMembershipId,
    };
  }

  async updateProfile(
    auth: AuthenticatedAccount,
    patch: { readonly displayName?: string; readonly locale?: PlatformLocale },
  ): Promise<AccountMeResponseDto> {
    const { store, clock } = this.deps;
    await store.updateProfile(auth.account.id, patch, clock.nowMs());
    const state = await store.getAccountState(auth.account.id);
    return this.me({ ...auth, account: state?.account ?? auth.account });
  }

  async selectMembership(
    auth: AuthenticatedAccount,
    membershipId: string,
  ): Promise<SelectMembershipResponseDto> {
    const { store, clock } = this.deps;
    const nowMs = clock.nowMs();
    const membership = auth.memberships.find((m) => m.id === membershipId);
    if (!membership || membership.status !== 'active') {
      throw new IdentityError('MEMBERSHIP_NOT_ACTIVE', 403, 'This role is not available');
    }
    if (requiresSecondFactor(membership) && auth.session.secondFactorAtMs === null) {
      const grace = membership.secondFactorGraceUntilMs;
      if (grace === null || grace <= BigInt(nowMs)) {
        return {
          status: 'second_factor_required',
          enrollmentRequired: true,
          graceUntilMs: grace === null ? null : Number(grace),
        };
      }
    }
    await store.setActiveMembership({
      accountId: auth.account.id,
      sessionId: auth.session.id,
      membershipId: membership.id,
      nowMs,
    });
    const [dto] = await this.toMembershipDtos([membership]);
    if (!dto) {
      throw new Error('Membership DTO missing');
    }
    // The access token names the session, not the role, so it stays valid after a switch.
    return { status: 'ok', tokens: null, activeMembership: dto };
  }

  async listSessions(auth: AuthenticatedAccount): Promise<AccountSessionDto[]> {
    const sessions = await this.deps.store.listLiveSessions(
      auth.account.id,
      this.deps.clock.nowMs(),
    );
    return sessions.map((s) => ({
      id: s.id,
      platform: s.platform,
      deviceName: s.deviceName,
      createdAtMs: Number(s.createdAtMs),
      lastSeenAtMs: Number(s.lastSeenAtMs),
      current: s.id === auth.session.id,
    }));
  }

  async closeSessions(auth: AuthenticatedAccount, keepCurrent: boolean): Promise<number> {
    return this.deps.store.revokeSessions({
      accountId: auth.account.id,
      ...(keepCurrent ? { keepSessionId: auth.session.id } : {}),
      nowMs: this.deps.clock.nowMs(),
    });
  }

  private rateLimited(retryAfterSec: number): IdentityError {
    return new IdentityError(
      'CODE_RATE_LIMITED',
      429,
      'Too many codes requested, try again later',
      retryAfterSec,
    );
  }

  private async issueTokens(
    accountId: UuidV7,
    sessionId: UuidV7,
    refreshToken: string,
    nowMs: UnixMs,
  ): Promise<SessionTokensDto> {
    const access = await this.deps.tokens.signAccessToken(
      { accountId, sessionId },
      Number(nowMs),
      (await this.deps.policy()).accessTokenTtlSec,
    );
    return { accessToken: access.token, refreshToken, accessExpiresAtMs: access.expiresAtMs };
  }

  private toAccountDto(a: IdentityAccountRow): AccountDto {
    return {
      id: a.id,
      phone: a.phone,
      displayName: a.displayName,
      locale: a.locale,
      status: a.status,
      // The 180-day rule guards saved addresses and order history, which arrive in phase 1.
      historyLocked: false,
      createdAtMs: Number(a.createdAtMs),
    };
  }

  private async toMembershipDtos(rows: readonly IdentityMembershipRow[]): Promise<MembershipDto[]> {
    const names = new Map<string, string | null>();
    for (const m of rows) {
      if (m.organizationId !== null && !names.has(m.organizationId)) {
        names.set(m.organizationId, await this.deps.store.getOrganizationName(m.organizationId));
      }
    }
    return rows.map((m) => ({
      id: m.id,
      kind: m.kind,
      status: m.status,
      organizationId: m.organizationId,
      branchId: m.branchId,
      regionId: m.regionId,
      roleKeys: [...m.roleKeys],
      // A name when there is one; otherwise the client shows its own translated text for `kind`.
      label: (m.organizationId !== null ? names.get(m.organizationId) : null) ?? '',
      requiresSecondFactor: requiresSecondFactor(m),
    }));
  }
}
