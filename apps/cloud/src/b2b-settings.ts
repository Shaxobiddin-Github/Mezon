import { z } from 'zod';
import { defineSetting } from './settings/registry.js';

const GROUP = 'Ulgurji savdo (B2B)';
const scopes = ['region', 'organization', 'store'] as const;

/** Stage 9: online wholesale rules the merchant chooses. */
export const B2B_SETTINGS = {
  enabled: defineSetting({
    key: 'b2b.enabled',
    group: GROUP,
    title: 'Ulgurji xaridorlar shaxsiy havola orqali buyurtma bersin',
    hint: "Yoqilgan bo'lsa, kabinetda tanlangan mijozlarga (do'kon, kafe, korxona) havola beriladi: ular ulgurji narxni ko'radi va nasiyaga buyurtma bera oladi.",
    schema: z.boolean(),
    defaultValue: false,
    scopes: [...scopes],
    merchantEditable: true,
  }),
  minOrderTiyin: defineSetting({
    key: 'b2b.min_order_tiyin',
    group: GROUP,
    title: 'Ulgurji buyurtmaning eng kam summasi',
    hint: "0 bo'lsa, oddiy do'kon cheklovi qo'llanadi.",
    schema: z.number().int().min(0).max(100_000_000_000),
    defaultValue: 0,
    scopes: [...scopes],
    merchantEditable: true,
    unit: 'money',
  }),
  creditOrders: defineSetting({
    key: 'b2b.credit_orders_allowed',
    group: GROUP,
    title: 'Ulgurji xaridor onlayn nasiyaga buyurtma bera olsin',
    hint: "Faqat kabinetda nasiyaga ruxsat berilgan va kassada kredit limiti bor xaridorga. Buyurtma limitning bo'sh qismiga sig'ishi kerak.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: [...scopes],
    merchantEditable: true,
  }),
  blockWhenOverdue: defineSetting({
    key: 'b2b.block_when_overdue',
    group: GROUP,
    title: 'Muddati oʻtgan qarzi bor xaridorga nasiya toʻxtatilsin',
    schema: z.boolean(),
    defaultValue: true,
    scopes: [...scopes],
    merchantEditable: true,
  }),
  tiersForAll: defineSetting({
    key: 'shop.wholesale_tiers_for_all',
    group: GROUP,
    title: 'Hajmga qarab narx onlayn doʻkonda hamma xaridorga koʻrinsin',
    hint: "O'chiq bo'lsa, kassadagi hajm narxlari onlaynda faqat ulgurji xaridorlarga qo'llanadi.",
    schema: z.boolean(),
    defaultValue: false,
    scopes: [...scopes],
    merchantEditable: true,
  }),
} as const;

export const b2bSettingDefinitions = Object.values(B2B_SETTINGS);
