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

export interface PaymentProviderState {
  readonly provider: PaymentProvider;
  readonly environment: PaymentEnvironment;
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
  return Promise.all(
    PAYMENT_PROVIDERS.map(async (provider) => {
      const [enabled, environment] = await Promise.all([
        settings.get(PAYMENT_SETTINGS[provider].enabled, context),
        settings.get(PAYMENT_SETTINGS[provider].environment, context),
      ]);
      const secret = await settings.getSecret(paymentSecretKey(provider, environment), context);
      const hasCredentials = secret !== null && secret !== '';
      return {
        provider,
        environment,
        enabled,
        hasCredentials,
        available: enabled && hasCredentials,
      };
    }),
  );
}
