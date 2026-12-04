import { z } from 'zod';
import { defineSetting } from './settings/registry.js';

const GROUP = 'Litsenziyali tovarlar';
const kinds = z
  .array(z.string().regex(/^[a-z0-9_]{1,40}$/))
  .max(50)
  .refine((a) => new Set(a).size === a.length, 'No duplicates');

/**
 * Stage 8: licensed goods (alcohol, tobacco, pharmacy …). What may be sold online and delivered
 * depends on the law and the region, so the platform decides it per region or merchant; until a
 * lawyer's opinion everything starts switched off (licensed goods stay in the kassa only).
 */
export const LICENCE_SETTINGS = {
  onlineKinds: defineSetting<string[]>({
    key: 'licence.online_kinds',
    group: GROUP,
    title: 'Onlayn sotishga ruxsat etilgan litsenziya turlari',
    hint: "Masalan alcohol, tobacco, pharmacy. Ro'yxatda yo'q turdagi tovar onlayn do'konda ko'rinmaydi va buyurtma qilinmaydi (kassada sotilaveradi).",
    schema: kinds,
    defaultValue: [],
    scopes: ['region', 'organization'],
  }),
  deliveryKinds: defineSetting<string[]>({
    key: 'licence.delivery_kinds',
    group: GROUP,
    title: 'Yetkazib berishga ruxsat etilgan litsenziya turlari',
    hint: "Onlayn sotiladigan, lekin bu ro'yxatda yo'q turdagi tovarni xaridor faqat olib ketadi.",
    schema: kinds,
    defaultValue: [],
    scopes: ['region', 'organization'],
  }),
  permitRequired: defineSetting({
    key: 'licence.permit_required',
    group: GROUP,
    title: 'Onlayn sotish uchun amaldagi litsenziya kiritilgan boʻlsin',
    hint: "Yoqilgan bo'lsa, sotuvchi kabinetda shu turdagi litsenziyasini (raqam, muddat) kiritmaguncha yoki muddati o'tsa, tovar onlayn sotilmaydi.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region', 'organization'],
  }),
  warnDays: defineSetting({
    key: 'licence.warn_days',
    group: GROUP,
    title: 'Litsenziya muddati tugashidan necha kun oldin ogohlantirilsin',
    schema: z.number().int().min(0).max(365),
    defaultValue: 30,
    scopes: ['region', 'organization'],
    merchantEditable: true,
    unit: 'count',
  }),
  courierAgeCheck: defineSetting({
    key: 'shop.age.courier_check_required',
    group: GROUP,
    title: 'Kuryer yosh cheklovli tovarni hujjat tekshirib topshirsin',
    hint: "Yoqilgan bo'lsa, kuryer sahifasida «Hujjatni tekshirdim» bosilmaguncha «Topshirdim» tugmasi ishlamaydi.",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
} as const;

export const licenceSettingDefinitions = Object.values(LICENCE_SETTINGS);
