/**
 * Numbers the specification leaves open. They are defaults, not decisions: the settings
 * mechanism (a later phase 0 step) will override them per region from the platform panel.
 */
export interface IdentityPolicy {
  readonly codeLength: number;
  readonly codeTtlSec: number;
  readonly codeMaxAttempts: number;
  /** A new code for the same phone is refused for this long after the previous one. */
  readonly resendAfterSec: number;
  readonly maxCodesPerPhonePerHour: number;
  readonly maxCodesPerPhonePerDay: number;
  readonly maxCodesPerDevicePerHour: number;
  readonly maxCodesPerIpPerHour: number;
  /** Cost guard: above this the platform stops sending codes for the rest of the day. */
  readonly maxCodesPerDayTotal: number;
  /** Coarse per-address HTTP limits in front of the service limits. */
  readonly codeRequestsPerMinutePerIp: number;
  readonly verifyRequestsPerMinutePerIp: number;
  readonly sessionTtlSec: number;
  readonly accessTokenTtlSec: number;
  /** Phone prefixes that may sign in. */
  readonly allowedPhonePrefixes: readonly string[];
}

export const DEFAULT_IDENTITY_POLICY: IdentityPolicy = {
  codeLength: 6,
  codeTtlSec: 5 * 60,
  codeMaxAttempts: 5,
  resendAfterSec: 60,
  maxCodesPerPhonePerHour: 3,
  maxCodesPerPhonePerDay: 5,
  maxCodesPerDevicePerHour: 10,
  maxCodesPerIpPerHour: 30,
  maxCodesPerDayTotal: 2000,
  codeRequestsPerMinutePerIp: 10,
  verifyRequestsPerMinutePerIp: 30,
  sessionTtlSec: 30 * 24 * 60 * 60,
  accessTokenTtlSec: 15 * 60,
  allowedPhonePrefixes: ['+998'],
};
