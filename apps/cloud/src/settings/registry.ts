import type { SettingScopeKind } from '@mezon/db-cloud';
import type { z } from 'zod';

/**
 * One changeable number or choice. The code asks for it by definition, never by a literal, so
 * the default lives in exactly one place and the platform panel can list everything that may
 * be changed.
 */
export interface SettingDefinition<T> {
  /** Dotted, lower case: `identity.code.ttl_sec`. */
  readonly key: string;
  /** Group shown in the panel. */
  readonly group: string;
  /** Short Uzbek label for the panel. */
  readonly title: string;
  readonly schema: z.ZodType<T>;
  readonly defaultValue: T;
  /** Where the value may be overridden. The platform scope is always allowed. */
  readonly scopes: readonly SettingScopeKind[];
  /**
   * Merchants and drivers must hear about a change this many days before it takes effect
   * (tariffs, fees). An urgent change is still possible, but it has to be marked as such.
   */
  readonly minNoticeDays?: number;
  /**
   * The merchant changes this one in the cabinet, for the whole organization or for one branch
   * (only the scopes among `organization` and `store` that `scopes` allows). The platform can
   * still set a default for everybody or for a region.
   */
  readonly merchantEditable?: boolean;
  /** One or two plain sentences for the merchant: what changes when the value changes. */
  readonly hint?: string;
  /** Labels for the allowed values of a choice (value → short Uzbek text). */
  readonly options?: Readonly<Record<string, string>>;
  /** How the cabinet shows a number: `money` is tiyin shown as so'm. */
  readonly unit?: 'money' | 'minutes' | 'meters' | 'percent' | 'count';
}

/** A provider credential: stored encrypted, never returned by any API. */
export interface SecretDefinition {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  readonly scopes: readonly SettingScopeKind[];
}

export function defineSetting<T>(definition: SettingDefinition<T>): SettingDefinition<T> {
  return definition;
}

const KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,5}$/;

export class SettingsRegistry {
  private readonly settings = new Map<string, SettingDefinition<unknown>>();
  private readonly secrets = new Map<string, SecretDefinition>();

  register(...definitions: readonly SettingDefinition<unknown>[]): this {
    for (const definition of definitions) {
      this.assertFree(definition.key);
      const parsed = definition.schema.safeParse(definition.defaultValue);
      if (!parsed.success) {
        throw new Error(`Setting ${definition.key}: the default does not pass its own schema`);
      }
      if (
        definition.merchantEditable === true &&
        !definition.scopes.some((s) => s === 'organization' || s === 'store')
      ) {
        throw new Error(
          `Setting ${definition.key}: a merchant setting needs the organization or store scope`,
        );
      }
      this.settings.set(definition.key, definition);
    }
    return this;
  }

  registerSecret(...definitions: readonly SecretDefinition[]): this {
    for (const definition of definitions) {
      this.assertFree(definition.key);
      this.secrets.set(definition.key, definition);
    }
    return this;
  }

  setting(key: string): SettingDefinition<unknown> | undefined {
    return this.settings.get(key);
  }

  secret(key: string): SecretDefinition | undefined {
    return this.secrets.get(key);
  }

  listSettings(): SettingDefinition<unknown>[] {
    return [...this.settings.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  /** Settings the merchant may change in the cabinet. */
  listMerchantSettings(): SettingDefinition<unknown>[] {
    return this.listSettings().filter((d) => d.merchantEditable === true);
  }

  listSecrets(): SecretDefinition[] {
    return [...this.secrets.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  private assertFree(key: string): void {
    if (!KEY_PATTERN.test(key)) throw new Error(`Bad setting key: ${key}`);
    if (this.settings.has(key) || this.secrets.has(key)) {
      throw new Error(`Setting key registered twice: ${key}`);
    }
  }
}
