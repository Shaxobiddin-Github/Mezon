import { z } from 'zod';
import { defineSetting } from './settings/registry.js';

const GROUP = "Onlayn do'kon";

/**
 * Online shop rules the merchant chooses (per organization or per branch). The platform may
 * set a default for everybody or a region, the merchant overrides it in the cabinet.
 */
export const SHOP_SETTINGS = {
  fulfilmentModes: defineSetting<('pickup' | 'delivery')[]>({
    key: 'shop.fulfilment.modes',
    group: GROUP,
    title: 'Buyurtmani qanday topshirasiz',
    hint: "Faqat olib ketish, faqat yetkazib berish yoki ikkalasi. Xaridor faqat yoqilganlarini ko'radi.",
    schema: z
      .array(z.enum(['pickup', 'delivery']))
      .min(1)
      .refine((a) => new Set(a).size === a.length, 'No duplicates'),
    defaultValue: ['pickup', 'delivery'],
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    options: { pickup: 'Olib ketish', delivery: 'Yetkazib berish' },
  }),
  minOrderTotalTiyin: defineSetting({
    key: 'shop.orders.min_total_tiyin',
    group: GROUP,
    title: 'Eng kam buyurtma summasi',
    hint: "Savat bundan kam bo'lsa, buyurtma qabul qilinmaydi. 0 bo'lsa cheklov yo'q.",
    schema: z.number().int().min(0).max(100_000_000_000),
    defaultValue: 0,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    unit: 'money',
  }),
} as const;

export const shopSettingDefinitions = Object.values(SHOP_SETTINGS);
