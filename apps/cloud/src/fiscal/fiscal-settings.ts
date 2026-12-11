import { z } from 'zod';
import {
  type SecretDefinition,
  type SettingDefinition,
  defineSetting,
} from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';
import {
  FISCAL_ENVIRONMENTS,
  FISCAL_PROVIDERS,
  type FiscalEnvironment,
  type FiscalProvider,
} from './fiscal-register.js';

const GROUP = 'Fiskal kassa';

/**
 * Everything about the fiscal register is a setting, and all of it is off until someone turns
 * it on: no register is chosen, nothing is queued, nothing is sent.
 */
export const FISCAL_SETTINGS = {
  /** Off by default: no receipt is queued for a merchant until this is switched on. */
  enabled: defineSetting({
    key: 'fiscal.enabled',
    group: GROUP,
    title: 'Fiskal chek berish yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization'],
  }),
  provider: defineSetting<FiscalProvider>({
    key: 'fiscal.provider',
    group: GROUP,
    title: 'Fiskal kassa provayderi (none: ulanmagan)',
    schema: z.enum(FISCAL_PROVIDERS),
    defaultValue: 'none',
    scopes: ['organization'],
  }),
  environment: defineSetting<FiscalEnvironment>({
    key: 'fiscal.environment',
    group: GROUP,
    title: 'Fiskal kassa muhiti (sandbox yoki live)',
    schema: z.enum(FISCAL_ENVIRONMENTS),
    defaultValue: 'sandbox',
    scopes: ['organization'],
  }),
  retryMaxAttempts: defineSetting({
    key: 'fiscal.retry.max_attempts',
    group: GROUP,
    title: 'Chekni yuborishga urinishlar soni',
    schema: z.number().int().min(1).max(100),
    defaultValue: 10,
    scopes: [],
  }),
  retryBaseDelaySec: defineSetting({
    key: 'fiscal.retry.base_delay_sec',
    group: GROUP,
    title: "Birinchi qayta urinishgacha kutish (soniya; har safar ikki baravar o'sadi)",
    schema: z.number().int().min(1).max(3600),
    defaultValue: 30,
    scopes: [],
  }),
  retryMaxDelaySec: defineSetting({
    key: 'fiscal.retry.max_delay_sec',
    group: GROUP,
    title: 'Qayta urinishlar orasidagi eng uzun kutish (soniya)',
    schema: z.number().int().min(1).max(86_400),
    defaultValue: 3600,
    scopes: [],
  }),
  workerBatchSize: defineSetting({
    key: 'fiscal.worker.batch_size',
    group: GROUP,
    title: 'Bir aylanishda yuboriladigan cheklar soni',
    schema: z.number().int().min(1).max(500),
    defaultValue: 20,
    scopes: [],
  }),
  workerLeaseSec: defineSetting({
    key: 'fiscal.worker.lease_sec',
    group: GROUP,
    title: 'Chek bitta ishchida ushlab turiladigan vaqt (soniya)',
    schema: z.number().int().min(10).max(3600),
    defaultValue: 120,
    scopes: [],
  }),
} as const;

export function fiscalSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(FISCAL_SETTINGS);
}

const REAL_PROVIDERS = FISCAL_PROVIDERS.filter((p) => p !== 'none');

const providerTitle: Readonly<Record<FiscalProvider, string>> = {
  none: 'Ulanmagan',
  regos: 'REGOS',
  multikassa: 'Multikassa',
};

export const fiscalSecretKey = (provider: FiscalProvider, environment: FiscalEnvironment) =>
  `fiscal.${provider}.${environment}.credentials`;

/**
 * Register accounts. Each merchant is the taxpayer and has its own virtual register, so the
 * credentials are stored per merchant, encrypted. Sandbox and live are separate slots, so a
 * test key cannot issue a real receipt by a flipped switch alone. The value is whatever the
 * provider's adapter expects (usually a JSON object of the fields the provider issues).
 */
export const FISCAL_SECRETS: readonly SecretDefinition[] = REAL_PROVIDERS.flatMap((provider) =>
  FISCAL_ENVIRONMENTS.map((environment) => ({
    key: fiscalSecretKey(provider, environment),
    group: GROUP,
    title: `${providerTitle[provider]}: ${environment === 'live' ? 'jonli' : 'sinov'} kassa kalitlari`,
    scopes: ['organization'],
  })),
);

export interface FiscalConfig {
  readonly enabled: boolean;
  readonly provider: FiscalProvider;
  readonly environment: FiscalEnvironment;
  /** Credentials of the chosen provider and environment are stored. Never the value itself. */
  readonly hasCredentials: boolean;
}

/** What is switched on for this merchant. Never returns a credential. */
export async function loadFiscalConfig(
  settings: SettingsService,
  context: SettingContext,
): Promise<FiscalConfig> {
  const [enabled, provider, environment] = await Promise.all([
    settings.get(FISCAL_SETTINGS.enabled, context),
    settings.get(FISCAL_SETTINGS.provider, context),
    settings.get(FISCAL_SETTINGS.environment, context),
  ]);
  const secret =
    provider === 'none'
      ? null
      : await settings.getSecret(fiscalSecretKey(provider, environment), context);
  return { enabled, provider, environment, hasCredentials: secret !== null && secret !== '' };
}
