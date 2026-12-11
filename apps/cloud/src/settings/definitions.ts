import { z } from 'zod';
import { ADDRESS_SECRETS, addressSettingDefinitions } from '../addresses/address-settings.js';
import { CATALOG_CONTROL_SETTINGS } from '../catalog/catalog-control.js';
import { antifraudSettingDefinitions } from '../antifraud/antifraud-settings.js';
import { subscriptionSettingDefinitions } from '../billing/subscription-settings.js';
import { driverSettingDefinitions } from '../drivers/driver-settings.js';
import { dispatchSettingDefinitions } from '../delivery/dispatch-settings.js';
import { ledgerSettingDefinitions } from '../delivery/ledger.js';
import { chatSettingDefinitions } from '../chat/chat-settings.js';
import { financeSettingDefinitions } from '../finance/finance.js';
import { deliveryOrderSettingDefinitions } from '../delivery/order-settings.js';
import { deliveryPricingSettingDefinitions } from '../delivery/pricing.js';
import { ACCOUNT_DELETION_SETTINGS } from '../identity/account-deletion-service.js';
import { FISCAL_SECRETS, fiscalSettingDefinitions } from '../fiscal/fiscal-settings.js';
import { DEFAULT_IDENTITY_POLICY, type IdentityPolicy } from '../identity/policy.js';
import { LEGAL_SETTINGS } from '../legal/legal-settings.js';
import { MESSAGE_TEMPLATES, MESSAGING_SETTINGS } from '../messaging/templates.js';
import { PAYMENT_SECRETS, paymentSettingDefinitions } from '../payments/payment-settings.js';
import { PAYME_SETTINGS } from '../payments/payme-merchant.js';
import { STAFF_WORK_SETTINGS } from '../platform/staff-settings.js';
import { ratingSettingDefinitions } from '../ratings/rating-settings.js';
import { returnSettingDefinitions } from '../returns/return-settings.js';
import { EVENT_SETTINGS } from '../runtime/events.js';
import { shopSettingDefinitions } from '../shop-settings.js';
import { bookingSettingDefinitions } from '../booking-settings.js';
import { licenceSettingDefinitions } from '../licence-settings.js';
import { b2bSettingDefinitions } from '../b2b-settings.js';
import { APP_VERSION_SETTINGS, MODULE_SETTINGS } from '../runtime/modules.js';
import { TICKET_SETTINGS } from '../tickets/ticket-settings.js';
import { type SettingDefinition, SettingsRegistry, defineSetting } from './registry.js';
import type { SettingContext, SettingsService } from './settings-service.js';

const count = (max: number) => z.number().int().min(1).max(max);

const IDENTITY_GROUP = 'Kirish va xavfsizlik';

/**
 * Sign-in rules. The defaults are the numbers proposed in the specification; none of them is
 * a decision, so each one is a setting.
 */
export const IDENTITY_SETTINGS = {
  codeLength: defineSetting({
    key: 'identity.code.length',
    group: IDENTITY_GROUP,
    title: 'Kirish kodi uzunligi (raqamlar soni)',
    schema: z.number().int().min(4).max(8),
    defaultValue: DEFAULT_IDENTITY_POLICY.codeLength,
    scopes: [],
  }),
  codeTtlSec: defineSetting({
    key: 'identity.code.ttl_sec',
    group: IDENTITY_GROUP,
    title: 'Kirish kodi amal qilish muddati (soniya)',
    schema: z.number().int().min(60).max(1800),
    defaultValue: DEFAULT_IDENTITY_POLICY.codeTtlSec,
    scopes: [],
  }),
  codeMaxAttempts: defineSetting({
    key: 'identity.code.max_attempts',
    group: IDENTITY_GROUP,
    title: "Bitta kodga noto'g'ri urinishlar soni",
    schema: count(10),
    defaultValue: DEFAULT_IDENTITY_POLICY.codeMaxAttempts,
    scopes: [],
  }),
  resendAfterSec: defineSetting({
    key: 'identity.code.resend_after_sec',
    group: IDENTITY_GROUP,
    title: "Kodni qayta so'rash oralig'i (soniya)",
    schema: z.number().int().min(10).max(600),
    defaultValue: DEFAULT_IDENTITY_POLICY.resendAfterSec,
    scopes: [],
  }),
  maxCodesPerPhonePerHour: defineSetting({
    key: 'identity.limits.codes_per_phone_per_hour',
    group: IDENTITY_GROUP,
    title: 'Bitta raqamga soatiga kodlar soni',
    schema: count(100),
    defaultValue: DEFAULT_IDENTITY_POLICY.maxCodesPerPhonePerHour,
    scopes: [],
  }),
  maxCodesPerPhonePerDay: defineSetting({
    key: 'identity.limits.codes_per_phone_per_day',
    group: IDENTITY_GROUP,
    title: 'Bitta raqamga kuniga kodlar soni',
    schema: count(500),
    defaultValue: DEFAULT_IDENTITY_POLICY.maxCodesPerPhonePerDay,
    scopes: [],
  }),
  maxCodesPerDevicePerHour: defineSetting({
    key: 'identity.limits.codes_per_device_per_hour',
    group: IDENTITY_GROUP,
    title: 'Bitta qurilmaga soatiga kodlar soni',
    schema: count(500),
    defaultValue: DEFAULT_IDENTITY_POLICY.maxCodesPerDevicePerHour,
    scopes: [],
  }),
  maxCodesPerIpPerHour: defineSetting({
    key: 'identity.limits.codes_per_ip_per_hour',
    group: IDENTITY_GROUP,
    title: 'Bitta IP manzilga soatiga kodlar soni',
    schema: count(10_000),
    defaultValue: DEFAULT_IDENTITY_POLICY.maxCodesPerIpPerHour,
    scopes: [],
  }),
  maxCodesPerDayTotal: defineSetting({
    key: 'identity.limits.codes_per_day_total',
    group: IDENTITY_GROUP,
    title: "Platforma bo'yicha kuniga jami kodlar (xarajat chegarasi)",
    schema: count(10_000_000),
    defaultValue: DEFAULT_IDENTITY_POLICY.maxCodesPerDayTotal,
    scopes: [],
  }),
  sessionTtlSec: defineSetting({
    key: 'identity.session.ttl_sec',
    group: IDENTITY_GROUP,
    title: 'Sessiya muddati (soniya)',
    schema: z
      .number()
      .int()
      .min(3600)
      .max(365 * 86_400),
    defaultValue: DEFAULT_IDENTITY_POLICY.sessionTtlSec,
    scopes: [],
  }),
  accessTokenTtlSec: defineSetting({
    key: 'identity.session.access_token_ttl_sec',
    group: IDENTITY_GROUP,
    title: 'Kirish tokeni muddati (soniya)',
    schema: z.number().int().min(60).max(3600),
    defaultValue: DEFAULT_IDENTITY_POLICY.accessTokenTtlSec,
    scopes: [],
  }),
  allowedPhonePrefixes: defineSetting({
    key: 'identity.phone.allowed_prefixes',
    group: IDENTITY_GROUP,
    title: 'Kirishga ruxsat etilgan telefon kodlari',
    schema: z
      .array(z.string().regex(/^\+[1-9][0-9]{0,5}$/))
      .min(1)
      .max(50),
    defaultValue: [...DEFAULT_IDENTITY_POLICY.allowedPhonePrefixes],
    scopes: [],
  }),
  /** Used by `accounts:migrate` when it gives an existing owner their role in the new account. */
  migratedOwnerSecondFactorGraceDays: defineSetting({
    key: 'identity.second_factor.migrated_owner_grace_days',
    group: IDENTITY_GROUP,
    title: "Ko'chirilgan egalarga ikkinchi omilni yoqish uchun beriladigan muddat (kun)",
    schema: z.number().int().min(0).max(365),
    defaultValue: 14,
    scopes: [],
  }),
} as const;

/** Provider credentials that can be entered before the matching adapter is switched on. */
export const PLATFORM_SECRETS = [
  {
    key: 'messaging.sms.credentials',
    group: 'Xabar yuborish',
    title: 'SMS provayder hisobi (kalit yoki login va parol)',
    scopes: [],
  },
  {
    key: 'messaging.telegram.bot_token',
    group: 'Xabar yuborish',
    title: 'Kirish kodlari uchun Telegram bot tokeni',
    scopes: [],
  },
] as const;

export function createSettingsRegistry(): SettingsRegistry {
  const all = (group: Record<string, unknown>) =>
    Object.values(group) as SettingDefinition<unknown>[];
  return new SettingsRegistry()
    .register(
      ...all(IDENTITY_SETTINGS),
      ...all(CATALOG_CONTROL_SETTINGS),
      ...all(ACCOUNT_DELETION_SETTINGS),
      ...all(MODULE_SETTINGS),
      ...Object.values(APP_VERSION_SETTINGS).flatMap(all),
      ...all(EVENT_SETTINGS),
      ...all(MESSAGING_SETTINGS),
      ...all(TICKET_SETTINGS),
      ...all(LEGAL_SETTINGS),
      ...all(STAFF_WORK_SETTINGS),
      ...subscriptionSettingDefinitions(),
      ...paymentSettingDefinitions(),
      ...addressSettingDefinitions(),
      ...driverSettingDefinitions(),
      ...fiscalSettingDefinitions(),
      PAYME_SETTINGS.allowedIps,
      ...deliveryPricingSettingDefinitions(),
      ...deliveryOrderSettingDefinitions(),
      ...dispatchSettingDefinitions(),
      ...ledgerSettingDefinitions(),
      ...(shopSettingDefinitions as readonly SettingDefinition<unknown>[]),
      ...(bookingSettingDefinitions as readonly SettingDefinition<unknown>[]),
      ...(licenceSettingDefinitions as readonly SettingDefinition<unknown>[]),
      ...(b2bSettingDefinitions as readonly SettingDefinition<unknown>[]),
      ...chatSettingDefinitions(),
      ...antifraudSettingDefinitions(),
      ...financeSettingDefinitions(),
      ...ratingSettingDefinitions(),
      ...returnSettingDefinitions(),
      ...Object.values(MESSAGE_TEMPLATES).map((t) => t.setting as SettingDefinition<unknown>),
    )
    .registerSecret(...PLATFORM_SECRETS, ...PAYMENT_SECRETS, ...ADDRESS_SECRETS, ...FISCAL_SECRETS);
}

/**
 * The sign-in policy in force right now. `fixed` wins over settings: it carries what only the
 * process knows (HTTP limits registered at start-up) and what a test pins down.
 */
export async function loadIdentityPolicy(
  settings: SettingsService,
  fixed: Partial<IdentityPolicy> = {},
  context: SettingContext = {},
): Promise<IdentityPolicy> {
  const s = IDENTITY_SETTINGS;
  const [
    codeLength,
    codeTtlSec,
    codeMaxAttempts,
    resendAfterSec,
    maxCodesPerPhonePerHour,
    maxCodesPerPhonePerDay,
    maxCodesPerDevicePerHour,
    maxCodesPerIpPerHour,
    maxCodesPerDayTotal,
    sessionTtlSec,
    accessTokenTtlSec,
    allowedPhonePrefixes,
  ] = await Promise.all([
    settings.get(s.codeLength, context),
    settings.get(s.codeTtlSec, context),
    settings.get(s.codeMaxAttempts, context),
    settings.get(s.resendAfterSec, context),
    settings.get(s.maxCodesPerPhonePerHour, context),
    settings.get(s.maxCodesPerPhonePerDay, context),
    settings.get(s.maxCodesPerDevicePerHour, context),
    settings.get(s.maxCodesPerIpPerHour, context),
    settings.get(s.maxCodesPerDayTotal, context),
    settings.get(s.sessionTtlSec, context),
    settings.get(s.accessTokenTtlSec, context),
    settings.get(s.allowedPhonePrefixes, context),
  ]);
  return {
    ...DEFAULT_IDENTITY_POLICY,
    codeLength,
    codeTtlSec,
    codeMaxAttempts,
    resendAfterSec,
    maxCodesPerPhonePerHour,
    maxCodesPerPhonePerDay,
    maxCodesPerDevicePerHour,
    maxCodesPerIpPerHour,
    maxCodesPerDayTotal,
    sessionTtlSec,
    accessTokenTtlSec,
    allowedPhonePrefixes,
    ...fixed,
  };
}
