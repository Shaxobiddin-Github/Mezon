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
  ageConfirmationRequired: defineSetting({
    key: 'shop.age.confirmation_required',
    group: GROUP,
    title: 'Yosh cheklovli tovarda xaridor yoshini tasdiqlasin',
    hint: "Yoqilgan bo'lsa, 18+ kabi tovar bor savatda xaridor «yoshim yetadi» belgisini qo'yadi. Topshirishda hujjat baribir tekshiriladi.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  prescriptionOnline: defineSetting({
    key: 'shop.prescription.online_allowed',
    group: GROUP,
    title: 'Retseptli tovar onlayn sotilsin',
    hint: "O'chiq bo'lsa, retsept talab qilinadigan tovarlar onlayn do'konda ko'rinmaydi, faqat kassada sotiladi.",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  stockDeductOn: defineSetting<'accepted' | 'ready' | 'done' | 'never'>({
    key: 'shop.orders.stock_deduct_on',
    group: GROUP,
    title: 'Kassasiz filialda buyurtma tovari qoldiqdan qachon chiqsin',
    hint: "Filialda kassa bo'lmasa, qoldiqni kabinet yuritadi. Buyurtma bekor qilinsa, chiqqan tovar qaytadi.",
    schema: z.enum(['accepted', 'ready', 'done', 'never']),
    defaultValue: 'done',
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    options: {
      accepted: 'Qabul qilinganda',
      ready: 'Tayyor boʻlganda',
      done: 'Topshirilganda',
      never: 'Chiqarilmasin',
    },
  }),
  allowNegativeStock: defineSetting({
    key: 'stock.cabinet.allow_negative',
    group: 'Ombor',
    title: "Kabinetda qoldiqdan ko'p hisobdan chiqarishga ruxsat",
    hint: "O'chiq bo'lsa, kassasiz filialda bor qoldiqdan ko'p tovarni hisobdan chiqarib bo'lmaydi.",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
} as const;

export const shopSettingDefinitions = Object.values(SHOP_SETTINGS);
