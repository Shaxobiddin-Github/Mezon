import type { ClientPlatform } from '@mezon/contracts';
import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const MODULE_GROUP = 'Modullar';

function moduleFlag(key: string, title: string): SettingDefinition<boolean> {
  return defineSetting({
    key: `modules.${key}.enabled`,
    group: MODULE_GROUP,
    title,
    schema: z.boolean(),
    // Everything starts switched off: a module is opened region by region, or for one shop first.
    defaultValue: false,
    scopes: ['region', 'organization'],
  });
}

/**
 * Module switches. Each one can be turned on for the whole platform, for a region (and
 * everything below it) or for a single organization, so a new service is first tried in one shop.
 */
export const MODULE_SETTINGS = {
  marketplace: moduleFlag('marketplace', "Bozor: do'konlar xaridorlarga ko'rinadi"),
  delivery: moduleFlag('delivery', 'Yetkazib berish'),
  pickup: moduleFlag('pickup', 'Olib ketish'),
  booking: moduleFlag('booking', 'Band qilish'),
  driverApp: moduleFlag('driver_app', 'Haydovchi ilovasi'),
} as const;

export type PlatformModule = keyof typeof MODULE_SETTINGS;

export async function resolveModules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<Record<PlatformModule, boolean>> {
  const names = Object.keys(MODULE_SETTINGS) as PlatformModule[];
  const values = await Promise.all(names.map((n) => settings.get(MODULE_SETTINGS[n], context)));
  return Object.fromEntries(names.map((n, i) => [n, values[i] === true])) as Record<
    PlatformModule,
    boolean
  >;
}

const version = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/, 'MAJOR.MINOR.PATCH');
const APP_GROUP = 'Ilova versiyalari';

function versionSettings(platform: 'web' | 'android' | 'ios', label: string) {
  return {
    minSupported: defineSetting({
      key: `apps.${platform}.min_supported_version`,
      group: APP_GROUP,
      title: `${label}: eng eski ruxsat etilgan versiya (undan pasti majburiy yangilanadi)`,
      schema: version,
      defaultValue: '0.0.0',
      scopes: [],
    }),
    latest: defineSetting({
      key: `apps.${platform}.latest_version`,
      group: APP_GROUP,
      title: `${label}: oxirgi versiya (undan pasti yangilash taklif qilinadi)`,
      schema: version,
      defaultValue: '0.0.0',
      scopes: [],
    }),
  };
}

export const APP_VERSION_SETTINGS = {
  web: versionSettings('web', 'Sayt'),
  android: versionSettings('android', 'Android ilova'),
  ios: versionSettings('ios', 'iOS ilova'),
} as const;

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

export type AppVersionStatus = 'ok' | 'update_recommended' | 'update_required';

/** The POS hub works offline and is never force-updated, so it is always `ok`. */
export async function checkAppVersion(
  settings: SettingsService,
  platform: ClientPlatform,
  current: string,
): Promise<{ status: AppVersionStatus; minSupportedVersion: string; latestVersion: string }> {
  if (platform === 'pos') {
    return { status: 'ok', minSupportedVersion: '0.0.0', latestVersion: current };
  }
  const defs = APP_VERSION_SETTINGS[platform];
  const [minSupportedVersion, latestVersion] = await Promise.all([
    settings.get(defs.minSupported),
    settings.get(defs.latest),
  ]);
  const status: AppVersionStatus =
    compareVersions(current, minSupportedVersion) < 0
      ? 'update_required'
      : compareVersions(current, latestVersion) < 0
        ? 'update_recommended'
        : 'ok';
  return { status, minSupportedVersion, latestVersion };
}
