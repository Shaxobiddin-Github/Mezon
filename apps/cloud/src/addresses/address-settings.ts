import { z } from 'zod';
import {
  type SecretDefinition,
  type SettingDefinition,
  defineSetting,
} from '../settings/registry.js';
import { GEOCODER_PROVIDERS, type GeocoderProvider } from './geocoder.js';

const GROUP = "Manzillar va mo'ljallar";

/**
 * Addresses and landmarks (specification 15.2). Everything starts switched off and every number
 * is a proposal, not a decision.
 */
export const ADDRESS_SETTINGS = {
  savedEnabled: defineSetting({
    key: 'addresses.saved.enabled',
    group: GROUP,
    title: 'Mijoz manzillarini saqlash yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: [],
  }),
  savedMaxPerAccount: defineSetting({
    key: 'addresses.saved.max_per_account',
    group: GROUP,
    title: 'Bitta mijoz saqlashi mumkin bo‘lgan manzillar soni',
    schema: z.number().int().min(1).max(100),
    defaultValue: 10,
    scopes: [],
  }),
  landmarksEnabled: defineSetting({
    key: 'addresses.landmarks.enabled',
    group: GROUP,
    title: "Mo'ljallar bazasi va manzil qidirish yoqilgan",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region'],
  }),
  proposalsEnabled: defineSetting({
    key: 'addresses.landmarks.proposals_enabled',
    group: GROUP,
    title: "Mijoz yangi mo'ljal taklif qila oladi (xodim tasdiqlaydi)",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region'],
  }),
  proposalsPerDay: defineSetting({
    key: 'addresses.landmarks.proposals_per_day',
    group: GROUP,
    title: "Bitta mijoz kuniga taklif qilishi mumkin bo'lgan mo'ljallar soni",
    schema: z.number().int().min(1).max(100),
    defaultValue: 5,
    scopes: [],
  }),
  searchMinQueryLength: defineSetting({
    key: 'addresses.search.min_query_length',
    group: GROUP,
    title: 'Qidiruv boshlanadigan eng qisqa matn (belgilar)',
    schema: z.number().int().min(1).max(10),
    defaultValue: 2,
    scopes: [],
  }),
  searchMaxResults: defineSetting({
    key: 'addresses.search.max_results',
    group: GROUP,
    title: 'Qidiruv natijalari soni',
    schema: z.number().int().min(1).max(50),
    defaultValue: 10,
    scopes: [],
  }),
  geocoderProvider: defineSetting<GeocoderProvider>({
    key: 'addresses.geocoder.provider',
    group: GROUP,
    title: "Geokoder provayderi (none = tashqi xizmatga so'rov yuborilmaydi)",
    schema: z.enum(GEOCODER_PROVIDERS),
    defaultValue: 'none',
    scopes: ['region'],
  }),
  geocoderNominatimBaseUrl: defineSetting({
    key: 'addresses.geocoder.nominatim_base_url',
    group: GROUP,
    title: 'Nominatim server manzili',
    schema: z
      .string()
      .max(200)
      .regex(/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?(\/[\w./-]*)?$/i),
    defaultValue: 'https://nominatim.openstreetmap.org',
    scopes: [],
  }),
  geocoderUserAgent: defineSetting({
    key: 'addresses.geocoder.user_agent',
    group: GROUP,
    title: 'Geokoderga yuboriladigan User-Agent (provayder talab qiladi)',
    schema: z
      .string()
      .min(3)
      .max(120)
      .regex(/^[\x20-\x7e]+$/),
    defaultValue: 'address-search/1.0',
    scopes: [],
  }),
  geocoderTimeoutMs: defineSetting({
    key: 'addresses.geocoder.timeout_ms',
    group: GROUP,
    title: 'Geokoder javobini kutish vaqti (millisoniya)',
    schema: z.number().int().min(500).max(10_000),
    defaultValue: 3000,
    scopes: [],
  }),
  geocoderCountryCodes: defineSetting({
    key: 'addresses.geocoder.country_codes',
    group: GROUP,
    title: 'Geokoder qidiradigan davlatlar (ISO kodi)',
    schema: z.array(z.string().regex(/^[a-z]{2}$/)).max(10),
    defaultValue: ['uz'],
    scopes: [],
  }),
} as const;

/** For a paid provider added later; no adapter reads it yet. */
export const ADDRESS_SECRETS: readonly SecretDefinition[] = [
  {
    key: 'addresses.geocoder.api_key',
    group: GROUP,
    title: 'Pullik geokoder provayderi kaliti',
    scopes: [],
  },
];

export function addressSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(ADDRESS_SETTINGS);
}
