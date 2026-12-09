import { z } from 'zod';
import {
  type SecretDefinition,
  type SettingDefinition,
  defineSetting,
} from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = "Onlayn to'lov";

export const PAYMENT_PROVIDERS = ['payme', 'click'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

/** `sandbox` talks to the provider's test environment with its own keys; `live` moves real money. */
export const PAYMENT_ENVIRONMENTS = ['sandbox', 'live'] as const;
export type PaymentEnvironment = (typeof PAYMENT_ENVIRONMENTS)[number];

export const PAYMENT_CONTRACT_MODES = ['seller', 'platform'] as const;
export type PaymentContractMode = (typeof PAYMENT_CONTRACT_MODES)[number];

const mxik = z.string().regex(/^[0-9]{17}$/);
const packageCode = z.string().regex(/^[0-9]{1,20}$/);

const providerTitle: Readonly<Record<PaymentProvider, string>> = { payme: 'Payme', click: 'Click' };

function providerSettings(provider: PaymentProvider) {
  const title = providerTitle[provider];
  return {
    /** Off by default: a provider is offered to customers only after it is switched on. */
    enabled: defineSetting({
      key: `payments.${provider}.enabled`,
      group: GROUP,
      title: `${title}: mijozlarga taklif qilinadi`,
      schema: z.boolean(),
      defaultValue: false,
      scopes: ['region', 'organization'],
    }),
    environment: defineSetting<PaymentEnvironment>({
      key: `payments.${provider}.environment`,
      group: GROUP,
      title: `${title}: muhit (sandbox yoki live)`,
      schema: z.enum(PAYMENT_ENVIRONMENTS),
      defaultValue: 'sandbox',
      scopes: [],
    }),
  } as const;
}

export const PAYMENT_SETTINGS = {
  payme: providerSettings('payme'),
  click: providerSettings('click'),
  /**
   * Who holds the contract with Click and Payme (addendum 28.8). `seller`: every shop has its own
   * contract and the money goes straight to the shop. `platform`: one contract of the platform,
   * which then settles with the shops. The second mode makes the platform a holder of other
   * people's money, so choosing it is not enough: see `platformContractLegalOpinion`.
   */
  contractMode: defineSetting<PaymentContractMode>({
    key: 'payments.contract_mode',
    group: GROUP,
    title: 'Click va Payme shartnomasi kimda (seller: har bir sotuvchida, platform: platformada)',
    schema: z.enum(PAYMENT_CONTRACT_MODES),
    defaultValue: 'seller',
    scopes: ['region'],
  }),
  /**
   * The lock of the platform mode: until the lawyer's written opinion is recorded here, the
   * platform mode stays off whatever `contractMode` says. Platform scope only.
   */
  platformContractLegalOpinion: defineSetting({
    key: 'payments.platform_contract.legal_opinion',
    group: GROUP,
    title: 'Platforma shartnomasi rejimi uchun yurist xulosasi (olinganmi, hujjat raqami, sanasi)',
    schema: z.strictObject({
      received: z.boolean(),
      /** Number or name of the written opinion. */
      reference: z.string().trim().min(1).max(200).nullable(),
      /** `YYYY-MM-DD`. */
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
    }),
    defaultValue: { received: false, reference: null, date: null },
    scopes: [],
  }),
  /**
   * Both providers send every paid line to the tax system, so the delivery fee needs its own
   * classifier code. Empty until the accountant names it; online payment of a delivery order
   * stays unavailable until then.
   */
  deliveryFeeMxik: defineSetting({
    key: 'payments.receipt.delivery_fee.mxik',
    group: GROUP,
    title: 'Yetkazish haqi: MXIK kodi (17 raqam)',
    schema: mxik.nullable(),
    defaultValue: null,
    scopes: [],
  }),
  deliveryFeePackageCode: defineSetting({
    key: 'payments.receipt.delivery_fee.package_code',
    group: GROUP,
    title: 'Yetkazish haqi: qadoq kodi',
    schema: packageCode.nullable(),
    defaultValue: null,
    scopes: [],
  }),
  deliveryFeeVatRateBp: defineSetting({
    key: 'payments.receipt.delivery_fee.vat_rate_bp',
    group: GROUP,
    title: 'Yetkazish haqi: QQS stavkasi (yuzdan bir foizda, 1200 = 12%)',
    schema: z.number().int().min(0).max(10_000),
    defaultValue: 1200,
    scopes: [],
  }),
} as const;

export function paymentSettingDefinitions(): SettingDefinition<unknown>[] {
  const { payme, click, ...flat } = PAYMENT_SETTINGS;
  return [
    ...Object.values(payme),
    ...Object.values(click),
    ...Object.values(flat),
  ] as SettingDefinition<unknown>[];
}

/**
 * Provider accounts. Each shop signs its own contract with Click and Payme and the money goes
 * straight to the shop, so the keys are stored per merchant; a platform-wide value, if one is
 * ever entered, is only the fallback. Sandbox and live credentials are separate slots, so a
 * test key can never be used for real money by a flipped switch alone. Each value is a JSON
 * object of the fields that provider issues (Payme: merchant id and key; Click: service id,
 * merchant id, merchant user id and secret key).
 */
export const PAYMENT_SECRETS: readonly SecretDefinition[] = PAYMENT_PROVIDERS.flatMap((provider) =>
  PAYMENT_ENVIRONMENTS.map((environment) => ({
    key: `payments.${provider}.${environment}.credentials`,
    group: GROUP,
    title: `${providerTitle[provider]}: ${environment === 'live' ? 'jonli' : 'sinov'} hisob kalitlari`,
    scopes: ['organization'],
  })),
);

export const paymentSecretKey = (provider: PaymentProvider, environment: PaymentEnvironment) =>
  `payments.${provider}.${environment}.credentials`;

export interface PaymentContractState {
  /** The mode in force. */
  readonly mode: PaymentContractMode;
  /** The mode that was asked for in the settings. */
  readonly requested: PaymentContractMode;
  /** The platform mode was asked for but the lawyer's opinion is not recorded. */
  readonly lockedByLegal: boolean;
}

/**
 * Which contract mode is in force here. The platform mode needs both the choice and a recorded
 * legal opinion with its reference and date; anything less is the per-seller mode, so nobody
 * switches it on by accident.
 */
export async function resolvePaymentContractMode(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<PaymentContractState> {
  const [requested, opinion] = await Promise.all([
    settings.get(PAYMENT_SETTINGS.contractMode, context),
    settings.get(PAYMENT_SETTINGS.platformContractLegalOpinion, {}),
  ]);
  const cleared = opinion.received && opinion.reference !== null && opinion.date !== null;
  const mode = requested === 'platform' && cleared ? 'platform' : 'seller';
  return { mode, requested, lockedByLegal: requested === 'platform' && !cleared };
}

export interface PaymentProviderState {
  readonly provider: PaymentProvider;
  readonly environment: PaymentEnvironment;
  readonly contractMode: PaymentContractMode;
  /** Switched on for this place and merchant. */
  readonly enabled: boolean;
  /** Credentials of the chosen environment are stored. */
  readonly hasCredentials: boolean;
  /** Offered to the customer: switched on and able to work. */
  readonly available: boolean;
}

/** Which providers a customer of this merchant may be offered. Never returns a credential. */
export async function loadPaymentProviders(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<PaymentProviderState[]> {
  const contract = await resolvePaymentContractMode(settings, context);
  return Promise.all(
    PAYMENT_PROVIDERS.map(async (provider) => {
      const [enabled, environment] = await Promise.all([
        settings.get(PAYMENT_SETTINGS[provider].enabled, context),
        settings.get(PAYMENT_SETTINGS[provider].environment, context),
      ]);
      const secret = await settings.getSecret(
        paymentSecretKey(provider, environment),
        // Under the platform's contract a shop's own keys are not used.
        contract.mode === 'platform' ? {} : context,
      );
      const hasCredentials = secret !== null && secret !== '';
      return {
        provider,
        environment,
        contractMode: contract.mode,
        enabled,
        hasCredentials,
        available: enabled && hasCredentials,
      };
    }),
  );
}
