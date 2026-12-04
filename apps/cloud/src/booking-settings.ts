import { z } from 'zod';
import { defineSetting } from './settings/registry.js';

const GROUP = 'Bron (xizmatlar)';
const scopes = ['region', 'organization', 'store'] as const;

/**
 * Stage 7: booking rules the merchant chooses (per organization or per branch). Services,
 * masters / places and their hours are data in the cabinet; these are the rules around them.
 */
export const BOOKING_SETTINGS = {
  onlineEnabled: defineSetting({
    key: 'booking.online_enabled',
    group: GROUP,
    title: 'Mijozlar saytdan oʻzi bron qila olsin',
    hint: "O'chiq bo'lsa, bronni faqat xodim kabinetda kiritadi.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: [...scopes],
    merchantEditable: true,
  }),
  autoConfirm: defineSetting({
    key: 'booking.auto_confirm',
    group: GROUP,
    title: 'Saytdan kelgan bron darhol tasdiqlansin',
    hint: "O'chiq bo'lsa, bron «yangi» bo'lib keladi va xodim tasdiqlaydi.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: [...scopes],
    merchantEditable: true,
  }),
  chooseResource: defineSetting({
    key: 'booking.customer_chooses_resource',
    group: GROUP,
    title: 'Mijoz ustani (joyni) oʻzi tanlasin',
    hint: "O'chiq bo'lsa, mijoz faqat vaqtni tanlaydi, bo'sh usta avtomatik biriktiriladi.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: [...scopes],
    merchantEditable: true,
  }),
  slotStepMin: defineSetting({
    key: 'booking.slot_step_min',
    group: GROUP,
    title: 'Vaqtlar qadami',
    hint: '15 boʻlsa, mijozga 10:00, 10:15, 10:30 … koʻrinadi.',
    schema: z.number().int().min(5).max(240),
    defaultValue: 15,
    scopes: [...scopes],
    merchantEditable: true,
    unit: 'minutes',
  }),
  leadMin: defineSetting({
    key: 'booking.lead_min',
    group: GROUP,
    title: 'Eng kamida qancha oldin bron qilinadi',
    hint: '60 boʻlsa, hozirdan bir soat keyingi vaqtlar koʻrinadi.',
    schema: z.number().int().min(0).max(10_080),
    defaultValue: 60,
    scopes: [...scopes],
    merchantEditable: true,
    unit: 'minutes',
  }),
  horizonDays: defineSetting({
    key: 'booking.horizon_days',
    group: GROUP,
    title: 'Necha kun oldinga bron qilish mumkin',
    schema: z.number().int().min(1).max(365),
    defaultValue: 30,
    scopes: [...scopes],
    merchantEditable: true,
    unit: 'count',
  }),
  cancelBeforeMin: defineSetting({
    key: 'booking.customer_cancel_before_min',
    group: GROUP,
    title: 'Mijoz bronni qancha oldin bekor qila oladi',
    hint: "120 bo'lsa, boshlanishiga 2 soatdan kam qolganda faqat telefon orqali bekor qilinadi.",
    schema: z.number().int().min(0).max(10_080),
    defaultValue: 120,
    scopes: [...scopes],
    merchantEditable: true,
    unit: 'minutes',
  }),
} as const;

export const bookingSettingDefinitions = Object.values(BOOKING_SETTINGS);
