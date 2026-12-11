import { z } from 'zod';
import { ClientPlatformSchema, EpochMsSchema, PlatformLocaleSchema } from './platform-common.js';

/**
 * Phase 0 unified account. One person has one Guzar account and any number of roles
 * (memberships) on it. The account is keyed by an internal id; the phone number is a
 * changeable attribute. Sign-in is phone + one-time code, no password. Platform staff and
 * organization owners must also pass a second factor (authenticator app) before they act
 * in that role. The POS PIN login is separate and unchanged.
 */

/**
 * Phone in E.164. A bare 9-digit number is treated as Uzbek (+998). The server decides
 * which country codes are open; the wire format does not hardcode it.
 */
export const AccountPhoneSchema = z.string().transform((raw, ctx): string => {
  const trimmed = raw.trim();
  if (!/^\+?[\d\s\-()]+$/.test(trimmed)) {
    ctx.addIssue({ code: 'custom', message: 'Phone number' });
    return z.NEVER;
  }
  const digits = trimmed.replace(/\D/g, '');
  const normalized = digits.length === 9 ? `+998${digits}` : `+${digits}`;
  if (!/^\+[1-9]\d{9,14}$/.test(normalized)) {
    ctx.addIssue({ code: 'custom', message: 'Phone number' });
    return z.NEVER;
  }
  return normalized;
});

/** Stable id of an app install or browser; rate limits and "new device" notices use it. */
export const DeviceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

/** How a one-time code travels. `test` shows the code on screen (staging, no provider yet). */
export const CodeChannelSchema = z.enum(['sms', 'telegram', 'test']);
export type CodeChannel = z.infer<typeof CodeChannelSchema>;

export const RequestLoginCodeRequestSchema = z.strictObject({
  phone: AccountPhoneSchema,
  deviceId: DeviceIdSchema,
  locale: PlatformLocaleSchema.optional(),
});
export type RequestLoginCodeRequestDto = z.infer<typeof RequestLoginCodeRequestSchema>;

/**
 * The answer is the same whether or not the phone already has an account, so the endpoint
 * cannot be used to probe who is registered.
 */
export const RequestLoginCodeResponseSchema = z.object({
  challengeId: z.string().uuid(),
  channel: CodeChannelSchema,
  codeLength: z.number().int().min(4).max(8),
  expiresInSec: z.number().int().positive(),
  resendAfterSec: z.number().int().nonnegative(),
  /** Present only on the `test` channel; never in production. */
  testCode: z.string().optional(),
});
export type RequestLoginCodeResponseDto = z.infer<typeof RequestLoginCodeResponseSchema>;

const OneTimeCodeSchema = z.string().regex(/^\d{4,8}$/);
const TotpCodeSchema = z.string().regex(/^\d{6}$/);

export const VerifyLoginCodeRequestSchema = z.strictObject({
  challengeId: z.string().uuid(),
  code: OneTimeCodeSchema,
  deviceId: DeviceIdSchema,
  platform: ClientPlatformSchema,
  deviceName: z.string().trim().min(1).max(80).optional(),
  /**
   * Legal document versions the person accepted on the sign-in screen (ids from
   * `GET /api/v1/legal/documents`). Optional: ignored while the consent mechanism is off.
   */
  acceptedLegalVersionIds: z.array(z.string().uuid()).max(20).optional(),
});
export type VerifyLoginCodeRequestDto = z.infer<typeof VerifyLoginCodeRequestSchema>;

export const AccountStatusSchema = z.enum(['active', 'blocked', 'archived']);
export type AccountStatus = z.infer<typeof AccountStatusSchema>;

export const AccountDtoSchema = z.object({
  id: z.string().uuid(),
  phone: z.string(),
  displayName: z.string().nullable(),
  locale: PlatformLocaleSchema,
  status: AccountStatusSchema,
  /**
   * True after 180 days without a sign-in: saved addresses and history stay hidden until
   * the person proves they are the same owner (the number may have been reassigned).
   */
  historyLocked: z.boolean(),
  createdAtMs: EpochMsSchema,
});
export type AccountDto = z.infer<typeof AccountDtoSchema>;

/**
 * What a person can be on the platform. Fine-grained rights of organization staff and
 * platform staff come from `roleKeys` (roles constructor), not from the kind.
 */
export const MembershipKindSchema = z.enum([
  'customer',
  'org_owner',
  'branch_manager',
  'org_staff',
  'org_courier',
  'driver',
  'fleet_owner',
  'platform_staff',
]);
export type MembershipKind = z.infer<typeof MembershipKindSchema>;

/** Kinds that must pass the second factor before a session may act in them. */
export const SECOND_FACTOR_MEMBERSHIP_KINDS: readonly MembershipKind[] = [
  'org_owner',
  'platform_staff',
];

export const MembershipStatusSchema = z.enum([
  'application',
  'in_review',
  'active',
  'suspended',
  'blocked',
]);
export type MembershipStatus = z.infer<typeof MembershipStatusSchema>;

export const MembershipDtoSchema = z.object({
  id: z.string().uuid(),
  kind: MembershipKindSchema,
  status: MembershipStatusSchema,
  /** Set for organization kinds and for `org_courier`. */
  organizationId: z.string().uuid().nullable(),
  /** Set when the membership is limited to one branch. */
  branchId: z.string().uuid().nullable(),
  /** Set when the membership is limited to one region (driver, region manager). */
  regionId: z.string().uuid().nullable(),
  roleKeys: z.array(z.string().min(1).max(60)),
  /** Ready-to-show name for the "who are you signing in as" screen. */
  label: z.string(),
  requiresSecondFactor: z.boolean(),
});
export type MembershipDto = z.infer<typeof MembershipDtoSchema>;

/**
 * Apps keep tokens themselves. A browser gets them as httpOnly cookies instead (the staff
 * session in its own cookie, scoped to `/admin`), and then this object is null.
 */
export const SessionTokensSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  accessExpiresAtMs: EpochMsSchema,
});
export type SessionTokensDto = z.infer<typeof SessionTokensSchema>;

export const VerifyLoginCodeResponseSchema = z.object({
  tokens: SessionTokensSchema.nullable(),
  account: AccountDtoSchema,
  memberships: z.array(MembershipDtoSchema),
  /** The role used last time; the client opens it directly when it is still active. */
  lastMembershipId: z.string().uuid().nullable(),
  isNewAccount: z.boolean(),
  /**
   * Present when the consent mechanism is on: true means a legal document is still waiting for
   * this account's acceptance (ask `GET /api/v1/legal/consents` and show the consent screen).
   */
  legalConsentRequired: z.boolean().optional(),
});
export type VerifyLoginCodeResponseDto = z.infer<typeof VerifyLoginCodeResponseSchema>;

export const AccountMeResponseSchema = z.object({
  account: AccountDtoSchema,
  memberships: z.array(MembershipDtoSchema),
  activeMembershipId: z.string().uuid().nullable(),
});
export type AccountMeResponseDto = z.infer<typeof AccountMeResponseSchema>;

/** Switch role without signing out. */
export const SelectMembershipRequestSchema = z.strictObject({
  membershipId: z.string().uuid(),
});
export type SelectMembershipRequestDto = z.infer<typeof SelectMembershipRequestSchema>;

export const SelectMembershipResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    tokens: SessionTokensSchema.nullable(),
    activeMembership: MembershipDtoSchema,
  }),
  z.object({
    status: z.literal('second_factor_required'),
    /** True when the account has no authenticator yet and must enrol first. */
    enrollmentRequired: z.boolean(),
    /** Existing owners may postpone enrolment until this moment; null means "now". */
    graceUntilMs: EpochMsSchema.nullable(),
  }),
]);
export type SelectMembershipResponseDto = z.infer<typeof SelectMembershipResponseSchema>;

export const SecondFactorEnrollStartResponseSchema = z.object({
  secretBase32: z.string(),
  otpauthUrl: z.string(),
});
export type SecondFactorEnrollStartResponseDto = z.infer<
  typeof SecondFactorEnrollStartResponseSchema
>;

export const SecondFactorCodeRequestSchema = z.strictObject({
  code: TotpCodeSchema,
});
export type SecondFactorCodeRequestDto = z.infer<typeof SecondFactorCodeRequestSchema>;

export const SecondFactorEnrollConfirmResponseSchema = z.object({
  /** Shown once; each code replaces the authenticator a single time. */
  recoveryCodes: z.array(z.string()),
});

/**
 * Dangerous actions (payout, tariff, block, granting a role) ask for the code again. The
 * session stays elevated for a short time only.
 */
export const StepUpResponseSchema = z.object({
  elevatedUntilMs: EpochMsSchema,
});
export type StepUpResponseDto = z.infer<typeof StepUpResponseSchema>;

export const RefreshSessionRequestSchema = z.strictObject({
  refreshToken: z.string().trim().min(10).max(500),
});
export type RefreshSessionRequestDto = z.infer<typeof RefreshSessionRequestSchema>;

export const AccountSessionDtoSchema = z.object({
  id: z.string().uuid(),
  platform: ClientPlatformSchema,
  deviceName: z.string().nullable(),
  createdAtMs: EpochMsSchema,
  lastSeenAtMs: EpochMsSchema,
  current: z.boolean(),
});
export type AccountSessionDto = z.infer<typeof AccountSessionDtoSchema>;

export const AccountSessionsResponseSchema = z.object({
  sessions: z.array(AccountSessionDtoSchema),
});

/** Lost phone: close every session, optionally keeping the one that asks. */
export const CloseSessionsRequestSchema = z.strictObject({
  keepCurrent: z.boolean(),
});
export type CloseSessionsRequestDto = z.infer<typeof CloseSessionsRequestSchema>;

export const CloseSessionsResponseSchema = z.object({
  closed: z.number().int().nonnegative(),
});

/**
 * Changing the number needs a code on the old number and a code on the new one. When the
 * old number is lost the change goes through an operator instead (not this endpoint).
 */
export const PhoneChangeStartRequestSchema = z.strictObject({
  newPhone: AccountPhoneSchema,
});
export type PhoneChangeStartRequestDto = z.infer<typeof PhoneChangeStartRequestSchema>;

export const PhoneChangeStartResponseSchema = z.object({
  oldPhoneChallengeId: z.string().uuid(),
  newPhoneChallengeId: z.string().uuid(),
  expiresInSec: z.number().int().positive(),
});

export const PhoneChangeConfirmRequestSchema = z.strictObject({
  oldPhoneChallengeId: z.string().uuid(),
  oldPhoneCode: OneTimeCodeSchema,
  newPhoneChallengeId: z.string().uuid(),
  newPhoneCode: OneTimeCodeSchema,
});
export type PhoneChangeConfirmRequestDto = z.infer<typeof PhoneChangeConfirmRequestSchema>;

export const UpdateAccountProfileRequestSchema = z.strictObject({
  displayName: z.string().trim().min(2).max(80).optional(),
  locale: PlatformLocaleSchema.optional(),
});
export type UpdateAccountProfileRequestDto = z.infer<typeof UpdateAccountProfileRequestSchema>;

/** Machine-readable reasons the identity endpoints answer with in the error envelope. */
export const IdentityErrorCodeSchema = z.enum([
  'CODE_INVALID',
  'CODE_EXPIRED',
  'CODE_ATTEMPTS_EXCEEDED',
  'CODE_RATE_LIMITED',
  'PHONE_NOT_ALLOWED',
  'PHONE_IN_USE',
  'ACCOUNT_BLOCKED',
  'MEMBERSHIP_NOT_ACTIVE',
  'SECOND_FACTOR_REQUIRED',
  'SECOND_FACTOR_INVALID',
  'STEP_UP_REQUIRED',
]);
export type IdentityErrorCode = z.infer<typeof IdentityErrorCodeSchema>;
