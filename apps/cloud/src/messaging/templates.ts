import type { PlatformLocale } from '@mezon/contracts';
import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const LOCALES = ['uz-Latn', 'uz-Cyrl', 'ru'] as const satisfies readonly PlatformLocale[];
const PLACEHOLDER = /\{([a-z][a-z0-9_]*)\}/g;
const TEXTS_GROUP = 'Xabar matnlari';
const MESSAGING_GROUP = 'Xabar yuborish';

export type LocalizedTemplate = Readonly<Record<PlatformLocale, string>>;

/**
 * A message text the platform sends (SMS, push, in-app). It is a setting, so the wording is
 * edited in the panel without a release, with history and an effective date like every other
 * setting. `{name}` marks a value filled in at send time.
 */
export interface TemplateDefinition<V extends string> {
  readonly setting: SettingDefinition<LocalizedTemplate>;
  /** Every placeholder the text may use. */
  readonly placeholders: readonly V[];
  /** Placeholders the text is useless without (a login message with no code). */
  readonly required: readonly V[];
}

function placeholdersOf(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1] ?? '');
}

export function defineTemplate<V extends string>(definition: {
  readonly key: string;
  readonly title: string;
  readonly placeholders: readonly V[];
  readonly required?: readonly V[];
  /** One SMS segment is 160 Latin or 70 Cyrillic characters; the limit is a guard, not a rule. */
  readonly maxLength?: number;
  readonly defaults: LocalizedTemplate;
}): TemplateDefinition<V> {
  const allowed = new Set<string>(definition.placeholders);
  const required = definition.required ?? [];
  const text = z
    .string()
    .trim()
    .min(1)
    .max(definition.maxLength ?? 1000)
    .superRefine((value, ctx) => {
      const used = placeholdersOf(value);
      for (const name of used) {
        if (!allowed.has(name)) {
          ctx.addIssue({ code: 'custom', message: `Unknown placeholder {${name}}` });
        }
      }
      for (const name of required) {
        if (!used.includes(name)) {
          ctx.addIssue({ code: 'custom', message: `The text must contain {${name}}` });
        }
      }
    });
  return {
    placeholders: definition.placeholders,
    required,
    setting: defineSetting<LocalizedTemplate>({
      key: definition.key,
      group: TEXTS_GROUP,
      title: definition.title,
      schema: z.strictObject({ 'uz-Latn': text, 'uz-Cyrl': text, ru: text }),
      defaultValue: definition.defaults,
      scopes: [],
    }),
  };
}

/** Fills a text in. Values are inserted as they are: one pass, so a value cannot inject a placeholder. */
export function fillTemplate<V extends string>(
  text: string,
  values: Readonly<Record<V, string | number>>,
): string {
  const lookup = values as Readonly<Record<string, string | number | undefined>>;
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const value = lookup[name];
    return value === undefined ? whole : String(value);
  });
}

export async function renderTemplate<V extends string>(
  settings: SettingsService,
  template: TemplateDefinition<V>,
  locale: PlatformLocale,
  values: Readonly<Record<V, string | number>>,
  context: SettingContext = {},
): Promise<string> {
  const texts = await settings.get(template.setting, context);
  return fillTemplate(texts[locale], values);
}

export const MESSAGE_TEMPLATES = {
  loginCode: defineTemplate({
    key: 'texts.login_code',
    title: 'Kirish kodi xabari',
    placeholders: ['code', 'ttl_min', 'sender'],
    required: ['code'],
    maxLength: 160,
    defaults: {
      'uz-Latn':
        '{sender}: kirish kodi {code}. Kodni hech kimga bermang. {ttl_min} daqiqa amal qiladi.',
      'uz-Cyrl': '{sender}: кириш коди {code}. Кодни ҳеч кимга берманг.',
      ru: '{sender}: код входа {code}. Никому не сообщайте код.',
    },
  }),
} as const;

const clockTime = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

/** Rules of specification section 12.2 that are numbers, not decisions. */
export const MESSAGING_SETTINGS = {
  senderName: defineSetting({
    key: 'messaging.sender_name',
    group: MESSAGING_GROUP,
    title: "Xabar jo'natuvchi nomi",
    schema: z.string().trim().min(1).max(11),
    defaultValue: 'Guzar',
    scopes: [],
  }),
  marketingQuietFrom: defineSetting({
    key: 'messaging.marketing.quiet_from',
    group: MESSAGING_GROUP,
    title: 'Reklama xabarlari yuborilmaydigan vaqt boshi (SS:DD)',
    schema: clockTime,
    defaultValue: '22:00',
    scopes: ['region'],
  }),
  marketingQuietTo: defineSetting({
    key: 'messaging.marketing.quiet_to',
    group: MESSAGING_GROUP,
    title: 'Reklama xabarlari yuborilmaydigan vaqt oxiri (SS:DD)',
    schema: clockTime,
    defaultValue: '08:00',
    scopes: ['region'],
  }),
  marketingMaxPerWeek: defineSetting({
    key: 'messaging.marketing.max_per_week',
    group: MESSAGING_GROUP,
    title: "Bir foydalanuvchiga haftasiga ko'pi bilan reklama xabarlari",
    schema: z.number().int().min(0).max(50),
    defaultValue: 2,
    scopes: [],
  }),
  /** Off until a channel is connected: nothing is sent and nothing is logged. */
  dispatchEnabled: defineSetting({
    key: 'messaging.dispatch.enabled',
    group: MESSAGING_GROUP,
    title: 'Xabar yuborish yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: [],
  }),
  /** Quiet hours are local time; Uzbekistan is UTC+5 the whole year. */
  utcOffsetMin: defineSetting({
    key: 'messaging.marketing.utc_offset_min',
    group: MESSAGING_GROUP,
    title: 'Mahalliy vaqtning UTC dan farqi (daqiqa)',
    schema: z.number().int().min(-720).max(840),
    defaultValue: 300,
    scopes: ['region'],
  }),
  logRetentionDays: defineSetting({
    key: 'messaging.log.retention_days',
    group: MESSAGING_GROUP,
    title: 'Xabarlar jurnalini saqlash muddati (kun)',
    schema: z.number().int().min(30).max(3650),
    defaultValue: 400,
    scopes: [],
  }),
} as const;

const minutesOf = (hhmm: string): number =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * True when a marketing message must wait. The window may cross midnight (22:00 to 08:00);
 * equal ends mean no quiet time. Order messages are never held back and do not ask this.
 */
export function isQuietTime(localMinuteOfDay: number, from: string, to: string): boolean {
  const start = minutesOf(from);
  const end = minutesOf(to);
  if (start === end) return false;
  return start < end
    ? localMinuteOfDay >= start && localMinuteOfDay < end
    : localMinuteOfDay >= start || localMinuteOfDay < end;
}

export const TEMPLATE_LOCALES = LOCALES;
