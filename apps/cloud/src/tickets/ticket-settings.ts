import { z } from 'zod';
import { defineSetting } from '../settings/registry.js';
import type { SettingsService } from '../settings/settings-service.js';

const GROUP = 'Murojaatlar';

const KEY = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);
const REQUESTER_KIND = z.enum(['customer', 'merchant', 'courier', 'guest']);
const minutes = z
  .number()
  .int()
  .min(1)
  .max(60 * 24 * 90);

const TicketTypeSchema = z.strictObject({
  key: KEY,
  titleUz: z.string().trim().min(1).max(80),
  titleRu: z.string().trim().min(1).max(80),
  /** Who may open a ticket of this type; an empty list means everybody. */
  requesterKinds: z.array(REQUESTER_KIND).max(4).default([]),
  /** Own deadlines of the type; without them the common ones apply. */
  firstResponseMin: minutes.optional(),
  resolveMin: minutes.optional(),
  /** A switched-off type stays readable on old tickets but cannot be chosen. */
  active: z.boolean().default(true),
});
export type TicketType = z.infer<typeof TicketTypeSchema>;

const TicketStatusSchema = z.strictObject({
  key: KEY,
  titleUz: z.string().trim().min(1).max(80),
  titleRu: z.string().trim().min(1).max(80),
  /**
   * What the status means for the timers: `open` — the platform works on it, `waiting` — the
   * requester has to answer (the resolve timer stands still), `closed` — finished.
   */
  category: z.enum(['open', 'waiting', 'closed']),
});
export type TicketStatus = z.infer<typeof TicketStatusSchema>;

const uniqueKeys = <T extends { key: string }>(list: T[]) =>
  new Set(list.map((i) => i.key)).size === list.length;

const DEFAULT_TYPES: TicketType[] = [
  { key: 'order', titleUz: 'Buyurtma', titleRu: 'Заказ', requesterKinds: [], active: true },
  {
    key: 'delivery',
    titleUz: 'Yetkazib berish',
    titleRu: 'Доставка',
    requesterKinds: [],
    active: true,
  },
  {
    key: 'payment',
    titleUz: "To'lov va pul qaytarish",
    titleRu: 'Оплата и возврат',
    requesterKinds: [],
    active: true,
  },
  {
    key: 'account',
    titleUz: 'Hisob va kirish',
    titleRu: 'Аккаунт и вход',
    requesterKinds: [],
    active: true,
  },
  { key: 'other', titleUz: 'Boshqa', titleRu: 'Другое', requesterKinds: [], active: true },
];

const DEFAULT_STATUSES: TicketStatus[] = [
  { key: 'new', titleUz: 'Yangi', titleRu: 'Новое', category: 'open' },
  { key: 'in_progress', titleUz: 'Ishlanmoqda', titleRu: 'В работе', category: 'open' },
  {
    key: 'waiting_requester',
    titleUz: 'Javobingiz kutilmoqda',
    titleRu: 'Ждём вашего ответа',
    category: 'waiting',
  },
  { key: 'resolved', titleUz: 'Hal qilindi', titleRu: 'Решено', category: 'closed' },
];

/**
 * Everything about complaints and requests that the business may want to change. The defaults
 * are starting values, not decisions.
 */
export const TICKET_SETTINGS = {
  enabled: defineSetting({
    key: 'support.tickets.enabled',
    group: GROUP,
    title: 'Murojaatlar moduli yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: [],
  }),
  guestEnabled: defineSetting({
    key: 'support.tickets.guest_enabled',
    group: GROUP,
    title: "Ro'yxatdan o'tmagan mehmon ham murojaat qoldira oladi",
    schema: z.boolean(),
    defaultValue: false,
    scopes: [],
  }),
  types: defineSetting({
    key: 'support.tickets.types',
    group: GROUP,
    title: 'Murojaat turlari',
    schema: z.array(TicketTypeSchema).min(1).max(50).refine(uniqueKeys, 'Type keys must differ'),
    defaultValue: DEFAULT_TYPES,
    scopes: [],
  }),
  statuses: defineSetting({
    key: 'support.tickets.statuses',
    group: GROUP,
    title: 'Murojaat holatlari (birinchisi — yangi murojaat holati)',
    schema: z
      .array(TicketStatusSchema)
      .min(2)
      .max(20)
      .refine(uniqueKeys, 'Status keys must differ')
      .refine((l) => l[0]?.category === 'open', 'The first status must be an open one')
      .refine((l) => l.some((s) => s.category === 'closed'), 'A closed status is required'),
    defaultValue: DEFAULT_STATUSES,
    scopes: [],
  }),
  firstResponseMin: defineSetting({
    key: 'support.tickets.sla.first_response_min',
    group: GROUP,
    title: 'Birinchi javob muddati (daqiqa)',
    schema: minutes,
    defaultValue: 30,
    scopes: [],
  }),
  resolveMin: defineSetting({
    key: 'support.tickets.sla.resolve_min',
    group: GROUP,
    title: 'Murojaatni hal qilish muddati (daqiqa)',
    schema: minutes,
    defaultValue: 24 * 60,
    scopes: [],
  }),
  maxOpenPerRequester: defineSetting({
    key: 'support.tickets.max_open_per_requester',
    group: GROUP,
    title: "Bir kishining yopilmagan murojaatlari soni (eng ko'pi)",
    schema: z.number().int().min(1).max(1000),
    defaultValue: 5,
    scopes: [],
  }),
  maxAttachments: defineSetting({
    key: 'support.tickets.max_attachments',
    group: GROUP,
    title: "Bitta xabardagi ilovalar soni (eng ko'pi)",
    schema: z.number().int().min(0).max(20),
    defaultValue: 5,
    scopes: [],
  }),
  reopenWindowHours: defineSetting({
    key: 'support.tickets.reopen_window_hours',
    group: GROUP,
    title: 'Yopilgan murojaatni javob bilan qayta ochish muddati (soat, 0 — ochilmaydi)',
    schema: z
      .number()
      .int()
      .min(0)
      .max(24 * 365),
    defaultValue: 72,
    scopes: [],
  }),
} as const;

export interface TicketPolicy {
  readonly enabled: boolean;
  readonly guestEnabled: boolean;
  readonly types: readonly TicketType[];
  readonly statuses: readonly TicketStatus[];
  readonly firstResponseMin: number;
  readonly resolveMin: number;
  readonly maxOpenPerRequester: number;
  readonly maxAttachments: number;
  readonly reopenWindowHours: number;
}

export async function loadTicketPolicy(settings: SettingsService): Promise<TicketPolicy> {
  const s = TICKET_SETTINGS;
  const [
    enabled,
    guestEnabled,
    types,
    statuses,
    firstResponseMin,
    resolveMin,
    maxOpenPerRequester,
    maxAttachments,
    reopenWindowHours,
  ] = await Promise.all([
    settings.get(s.enabled),
    settings.get(s.guestEnabled),
    settings.get(s.types),
    settings.get(s.statuses),
    settings.get(s.firstResponseMin),
    settings.get(s.resolveMin),
    settings.get(s.maxOpenPerRequester),
    settings.get(s.maxAttachments),
    settings.get(s.reopenWindowHours),
  ]);
  return {
    enabled,
    guestEnabled,
    types,
    statuses,
    firstResponseMin,
    resolveMin,
    maxOpenPerRequester,
    maxAttachments,
    reopenWindowHours,
  };
}
