import { describe, expect, it } from 'vitest';
import {
  AccountPhoneSchema,
  RequestLoginCodeRequestSchema,
  SECOND_FACTOR_MEMBERSHIP_KINDS,
  SelectMembershipResponseSchema,
  VerifyLoginCodeRequestSchema,
  VerifyLoginCodeResponseSchema,
} from './identity.js';
import {
  AppVersionCheckRequestSchema,
  IdempotencyKeySchema,
  LocalizedTextSchema,
} from './platform-common.js';

const DEVICE = 'dev_0123456789abcdef';
const UUID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('@mezon/contracts - unified account', () => {
  it('normalizes phones to E.164 and treats 9 digits as Uzbek', () => {
    expect(AccountPhoneSchema.parse(' 90 123-45-67 ')).toBe('+998901234567');
    expect(AccountPhoneSchema.parse('998901234567')).toBe('+998901234567');
    expect(AccountPhoneSchema.parse('+998 (90) 123 45 67')).toBe('+998901234567');
    expect(AccountPhoneSchema.parse('+7 912 345-67-89')).toBe('+79123456789');
  });

  it('rejects garbage phones as a validation issue, never a throw', () => {
    for (const bad of ['', 'abc', '12345', '+0901234567', '90123456789012345678', 'a@b.uz']) {
      expect(AccountPhoneSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('accepts a code request and refuses unknown fields', () => {
    const ok = RequestLoginCodeRequestSchema.safeParse({ phone: '901234567', deviceId: DEVICE });
    expect(ok.success).toBe(true);
    expect(
      RequestLoginCodeRequestSchema.safeParse({
        phone: '901234567',
        deviceId: DEVICE,
        password: 'x',
      }).success,
    ).toBe(false);
  });

  it('accepts only digit codes on verify', () => {
    const base = { challengeId: UUID, deviceId: DEVICE, platform: 'android' };
    expect(VerifyLoginCodeRequestSchema.safeParse({ ...base, code: '123456' }).success).toBe(true);
    expect(VerifyLoginCodeRequestSchema.safeParse({ ...base, code: '12a456' }).success).toBe(false);
    expect(VerifyLoginCodeRequestSchema.safeParse({ ...base, code: '123' }).success).toBe(false);
  });

  it('carries every role of one person in a single sign-in answer', () => {
    const membership = {
      status: 'active',
      organizationId: null,
      branchId: null,
      regionId: null,
      roleKeys: [],
      label: 'x',
    };
    const parsed = VerifyLoginCodeResponseSchema.safeParse({
      tokens: null,
      account: {
        id: UUID,
        phone: '+998901234567',
        displayName: null,
        locale: 'uz-Latn',
        status: 'active',
        historyLocked: false,
        createdAtMs: 1,
      },
      memberships: [
        { ...membership, id: UUID, kind: 'customer', requiresSecondFactor: false },
        { ...membership, id: UUID, kind: 'org_owner', requiresSecondFactor: true },
        { ...membership, id: UUID, kind: 'driver', requiresSecondFactor: false },
      ],
      lastMembershipId: null,
      isNewAccount: false,
    });
    expect(parsed.success).toBe(true);
  });

  it('asks owners and platform staff for a second factor', () => {
    expect(SECOND_FACTOR_MEMBERSHIP_KINDS).toEqual(['org_owner', 'platform_staff']);
    expect(
      SelectMembershipResponseSchema.safeParse({
        status: 'second_factor_required',
        enrollmentRequired: true,
        graceUntilMs: null,
      }).success,
    ).toBe(true);
    expect(SelectMembershipResponseSchema.safeParse({ status: 'maybe' }).success).toBe(false);
  });
});

describe('@mezon/contracts - platform common', () => {
  it('validates idempotency keys', () => {
    expect(IdempotencyKeySchema.safeParse('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b').success).toBe(
      true,
    );
    expect(IdempotencyKeySchema.safeParse('short').success).toBe(false);
    expect(IdempotencyKeySchema.safeParse('has space in the key 123').success).toBe(false);
  });

  it('requires Uzbek Latin text and keeps the other languages optional', () => {
    expect(LocalizedTextSchema.safeParse({ 'uz-Latn': 'Non' }).success).toBe(true);
    expect(LocalizedTextSchema.safeParse({ ru: 'Хлеб' }).success).toBe(false);
  });

  it('accepts only MAJOR.MINOR.PATCH app versions', () => {
    expect(
      AppVersionCheckRequestSchema.safeParse({ platform: 'android', version: '1.4.0' }).success,
    ).toBe(true);
    expect(
      AppVersionCheckRequestSchema.safeParse({ platform: 'android', version: '1.4' }).success,
    ).toBe(false);
  });
});
