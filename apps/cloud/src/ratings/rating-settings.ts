import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Baho va sharhlar';
const days = z.number().int().min(1).max(365);
const count = z.number().int().min(1).max(1000);

/**
 * Ratings and reviews (specification section 12.1). Switched off until a region or one merchant
 * turns it on; every number is the proposal for the pilot and stays a setting.
 */
export const RATING_SETTINGS = {
  enabled: defineSetting({
    key: 'ratings.enabled',
    group: GROUP,
    title: 'Baho va sharhlar yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization'],
  }),
  windowDays: defineSetting({
    key: 'ratings.window_days',
    group: GROUP,
    title: 'Yetkazilgandan keyin baho qo‘yish muddati (kun)',
    schema: days,
    defaultValue: 7,
    scopes: ['region', 'organization'],
  }),
  commentsEnabled: defineSetting({
    key: 'ratings.comments_enabled',
    group: GROUP,
    title: 'Bahoga matnli sharh yozish mumkin',
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region', 'organization'],
  }),
  commentMaxLength: defineSetting({
    key: 'ratings.comment_max_length',
    group: GROUP,
    title: 'Sharhning eng katta uzunligi (belgi)',
    schema: z.number().int().min(10).max(5000),
    defaultValue: 500,
    scopes: ['region'],
  }),
  merchantMinCount: defineSetting({
    key: 'ratings.merchant_min_count',
    group: GROUP,
    title: 'Sotuvchi reytingi ko‘rinishi uchun eng kam baholar soni',
    schema: count,
    defaultValue: 5,
    scopes: ['region'],
  }),
  courierMinCount: defineSetting({
    key: 'ratings.courier_min_count',
    group: GROUP,
    title: 'Kuryer reytingi ko‘rinishi uchun eng kam baholar soni',
    schema: count,
    defaultValue: 5,
    scopes: ['region'],
  }),
  appealWindowDays: defineSetting({
    key: 'ratings.appeal_window_days',
    group: GROUP,
    title: 'Bahoga e‘tiroz bildirish muddati (kun)',
    schema: days,
    defaultValue: 7,
    scopes: ['region'],
  }),
} as const;

export function ratingSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(RATING_SETTINGS);
}

export interface RatingRules {
  readonly enabled: boolean;
  readonly windowDays: number;
  readonly commentsEnabled: boolean;
  readonly commentMaxLength: number;
  readonly merchantMinCount: number;
  readonly courierMinCount: number;
  readonly appealWindowDays: number;
}

export async function loadRatingRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<RatingRules> {
  const s = RATING_SETTINGS;
  const [
    enabled,
    windowDays,
    commentsEnabled,
    commentMaxLength,
    merchantMinCount,
    courierMinCount,
    appealWindowDays,
  ] = await Promise.all([
    settings.get(s.enabled, context),
    settings.get(s.windowDays, context),
    settings.get(s.commentsEnabled, context),
    settings.get(s.commentMaxLength, context),
    settings.get(s.merchantMinCount, context),
    settings.get(s.courierMinCount, context),
    settings.get(s.appealWindowDays, context),
  ]);
  return {
    enabled,
    windowDays,
    commentsEnabled,
    commentMaxLength,
    merchantMinCount,
    courierMinCount,
    appealWindowDays,
  };
}
