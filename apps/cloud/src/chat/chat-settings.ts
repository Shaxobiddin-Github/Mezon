import { z } from 'zod';
import { DELIVERY_ORDER_STATUSES } from '../delivery/order-states.js';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = "Chat va qo'ng'iroq";

/** The sides a setting may name; `system` always writes and is not listed. */
export const CHAT_PARTY_KINDS = [
  'customer',
  'merchant',
  'courier',
  'operator',
  'dispatcher',
] as const;
const partyKind = z.enum(CHAT_PARTY_KINDS);
const orderStatus = z.enum(DELIVERY_ORDER_STATUSES as [string, ...string[]]);

/**
 * Order conversation and masked calling (specification section 15.3). Both start switched off;
 * every limit is a setting a region or one merchant may change.
 */
export const CHAT_SETTINGS = {
  enabled: defineSetting({
    key: 'chat.orders.enabled',
    group: GROUP,
    title: 'Buyurtma chati yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization'],
  }),
  writers: defineSetting({
    key: 'chat.orders.writers',
    group: GROUP,
    title: 'Chatga yoza oladigan tomonlar',
    schema: z.array(partyKind).max(CHAT_PARTY_KINDS.length),
    defaultValue: [...CHAT_PARTY_KINDS],
    scopes: ['region', 'organization'],
  }),
  maxMessageLength: defineSetting({
    key: 'chat.orders.max_message_length',
    group: GROUP,
    title: 'Bitta xabarning eng katta uzunligi (belgi)',
    // The table itself refuses more than 4 000.
    schema: z.number().int().min(1).max(4000),
    defaultValue: 1000,
    scopes: ['region', 'organization'],
  }),
  maxMessagesPerMinute: defineSetting({
    key: 'chat.orders.max_messages_per_minute',
    group: GROUP,
    title: 'Bir ishtirokchi bitta buyurtmaga bir daqiqada yoza oladigan xabarlar soni',
    schema: z.number().int().min(1).max(600),
    defaultValue: 20,
    scopes: ['region', 'organization'],
  }),
  closedStatuses: defineSetting({
    key: 'chat.orders.closed_statuses',
    group: GROUP,
    title: 'Chat yopiladigan buyurtma holatlari',
    schema: z.array(orderStatus).min(1).max(DELIVERY_ORDER_STATUSES.length),
    defaultValue: ['closed', 'cancelled'],
    scopes: ['region', 'organization'],
  }),
  closeGraceMin: defineSetting({
    key: 'chat.orders.close_grace_min',
    group: GROUP,
    title: 'Buyurtma yopilgandan keyin chat ochiq turadigan vaqt (daqiqa)',
    schema: z.number().int().min(0).max(10_080),
    defaultValue: 0,
    scopes: ['region', 'organization'],
  }),
  callsEnabled: defineSetting({
    key: 'calls.masked.enabled',
    group: GROUP,
    title: "Niqoblangan qo'ng'iroq yoqilgan",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization'],
  }),
  callProvider: defineSetting({
    key: 'calls.masked.provider',
    group: GROUP,
    title: "Niqoblangan qo'ng'iroq provayderi (kalit; `none` - ulanmagan)",
    schema: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
    defaultValue: 'none',
    scopes: ['region'],
  }),
  callSessionTtlSec: defineSetting({
    key: 'calls.masked.session_ttl_sec',
    group: GROUP,
    title: 'Niqoblangan raqam amal qiladigan vaqt (soniya)',
    schema: z.number().int().min(30).max(86_400),
    defaultValue: 600,
    scopes: ['region'],
  }),
  callers: defineSetting({
    key: 'calls.masked.callers',
    group: GROUP,
    title: "Qo'ng'iroq qila oladigan tomonlar",
    schema: z.array(partyKind).max(CHAT_PARTY_KINDS.length),
    defaultValue: [...CHAT_PARTY_KINDS],
    scopes: ['region', 'organization'],
  }),
} as const;

export function chatSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(CHAT_SETTINGS);
}

export interface ChatRules {
  readonly enabled: boolean;
  readonly writers: readonly string[];
  readonly maxMessageLength: number;
  readonly maxMessagesPerMinute: number;
  readonly closedStatuses: readonly string[];
  readonly closeGraceMin: number;
  readonly callsEnabled: boolean;
  readonly callProvider: string;
  readonly callSessionTtlSec: number;
  readonly callers: readonly string[];
}

export async function loadChatRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<ChatRules> {
  const s = CHAT_SETTINGS;
  const [
    enabled,
    writers,
    maxMessageLength,
    maxMessagesPerMinute,
    closedStatuses,
    closeGraceMin,
    callsEnabled,
    callProvider,
    callSessionTtlSec,
    callers,
  ] = await Promise.all([
    settings.get(s.enabled, context),
    settings.get(s.writers, context),
    settings.get(s.maxMessageLength, context),
    settings.get(s.maxMessagesPerMinute, context),
    settings.get(s.closedStatuses, context),
    settings.get(s.closeGraceMin, context),
    settings.get(s.callsEnabled, context),
    settings.get(s.callProvider, context),
    settings.get(s.callSessionTtlSec, context),
    settings.get(s.callers, context),
  ]);
  return {
    enabled,
    writers,
    maxMessageLength,
    maxMessagesPerMinute,
    closedStatuses,
    closeGraceMin,
    callsEnabled,
    callProvider,
    callSessionTtlSec,
    callers,
  };
}
