import { z } from 'zod';
import { defineSetting } from './settings/registry.js';

const GROUP = "Onlayn do'kon";
const DELIVERY = 'Yetkazib berish';
const KASSA = 'Kassa';
const HOURS = 'Ish vaqti va oshxona';

/** One delivery zone of the merchant's own couriers. */
const DeliveryZoneSchema = z.strictObject({
  /** Short stable code, e.g. "markaz". */
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
  name: z.string().trim().min(1).max(60),
  feeTiyin: z.number().int().min(0).max(10_000_000_000),
  /** Free delivery from this goods total; 0 = never free (the shop-wide rule applies). */
  freeFromTiyin: z.number().int().min(0).max(100_000_000_000).default(0),
  /** Smallest goods total for this zone; 0 = the shop minimum. */
  minOrderTiyin: z.number().int().min(0).max(100_000_000_000).default(0),
});
export type DeliveryZone = z.infer<typeof DeliveryZoneSchema>;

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
  deliveryFeeTiyin: defineSetting({
    key: 'shop.delivery.fee_tiyin',
    group: DELIVERY,
    title: 'Yetkazib berish narxi',
    hint: "Zonalar kiritilmagan bo'lsa, har bir yetkazishga shu narx qo'shiladi. 0 bo'lsa bepul.",
    schema: z.number().int().min(0).max(10_000_000_000),
    defaultValue: 0,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    unit: 'money',
  }),
  deliveryFreeFromTiyin: defineSetting({
    key: 'shop.delivery.free_from_tiyin',
    group: DELIVERY,
    title: 'Shu summadan yetkazish bepul',
    hint: "Savatdagi tovarlar summasi shunga yetsa, yetkazish haqi olinmaydi. 0 bo'lsa bu qoida yo'q.",
    schema: z.number().int().min(0).max(100_000_000_000),
    defaultValue: 0,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    unit: 'money',
  }),
  deliveryZones: defineSetting<DeliveryZone[]>({
    key: 'shop.delivery.zones',
    group: DELIVERY,
    title: 'Yetkazish zonalari',
    hint: "Har bir zona: id (lotin harflarda), nomi, narxi (feeTiyin), bepul chegarasi (freeFromTiyin) va eng kam summa (minOrderTiyin). Ro'yxat bo'sh bo'lsa, bitta umumiy narx ishlaydi.",
    schema: z
      .array(DeliveryZoneSchema)
      .max(50)
      .refine((a) => new Set(a.map((z) => z.id)).size === a.length, 'Zone ids must be unique'),
    defaultValue: [],
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  paymentMethods: defineSetting<('cash' | 'card' | 'transfer')[]>({
    key: 'shop.payment.methods',
    group: GROUP,
    title: "Qabul qilinadigan to'lov usullari",
    hint: "Xaridor buyurtmada shulardan birini tanlaydi va topshirishda to'laydi.",
    schema: z
      .array(z.enum(['cash', 'card', 'transfer']))
      .min(1)
      .refine((a) => new Set(a).size === a.length, 'No duplicates'),
    defaultValue: ['cash', 'card'],
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    options: { cash: 'Naqd', card: 'Karta (terminal)', transfer: "O'tkazma" },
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
  kassaOrdersEnabled: defineSetting({
    key: 'shop.kassa.orders_enabled',
    group: KASSA,
    title: 'Onlayn buyurtmalar kassada koʻrinsin',
    hint: "Yoqilgan bo'lsa, filial kassasi o'z buyurtmalarini ko'radi, qabul qiladi va savatga yuklab sotadi. Internet uzilsa, kassa oxirgi ro'yxatni ko'rsatib turadi va bosilgan holatlarni keyin yuboradi.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  kassaPollSeconds: defineSetting({
    key: 'shop.kassa.poll_seconds',
    group: KASSA,
    title: 'Kassa yangi buyurtmani necha soniyada tekshirsin',
    hint: 'Kamroq bo‘lsa buyurtma tezroq ko‘rinadi, lekin internet ko‘proq ishlatiladi.',
    schema: z.number().int().min(5).max(600),
    defaultValue: 20,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  kassaClosedVisibleHours: defineSetting({
    key: 'shop.kassa.closed_visible_hours',
    group: KASSA,
    title: 'Yopilgan buyurtma kassada necha soat koʻrinib tursin',
    hint: "Topshirilgan yoki bekor qilingan buyurtmalar shu vaqtgacha kassa ro'yxatida qoladi.",
    schema: z.number().int().min(0).max(168),
    defaultValue: 12,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    unit: 'count',
  }),
  courierPickupMarksReady: defineSetting({
    key: 'shop.courier.pickup_marks_ready',
    group: DELIVERY,
    title: 'Kuryer «oldim» desa buyurtma tayyor holatiga o‘tsin',
    hint: 'Kuryer sahifasida tovarni olganini belgilasa, buyurtma kassa va kabinetda «tayyor» bo‘lib ko‘rinadi.',
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  courierDeliveredClosesOrder: defineSetting({
    key: 'shop.courier.delivered_closes_order',
    group: DELIVERY,
    title: 'Kuryer «topshirdim» desa buyurtma yopilsin',
    hint: "O'chiq bo'lsa, kuryer belgisi faqat ko'rinadi, buyurtmani xodim o'zi yopadi.",
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  openFromMin: defineSetting({
    key: 'shop.hours.open_from_min',
    group: HOURS,
    title: 'Doʻkon ochiladigan vaqt (daqiqa)',
    hint: "Yarim tundan keyingi daqiqa, Toshkent vaqti: 540 = 09:00. Ochilish va yopilish teng bo'lsa (0 va 1440), doʻkon kun bo'yi ochiq.",
    schema: z.number().int().min(0).max(1439),
    defaultValue: 0,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    unit: 'minutes',
  }),
  openToMin: defineSetting({
    key: 'shop.hours.open_to_min',
    group: HOURS,
    title: 'Doʻkon yopiladigan vaqt (daqiqa)',
    hint: 'Yarim tundan keyingi daqiqa: 1320 = 22:00. Ochilishdan kichik bo‘lsa, tun bo‘yi ishlaydi (masalan 18:00 dan 03:00 gacha).',
    schema: z.number().int().min(0).max(1440),
    defaultValue: 1440,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    unit: 'minutes',
  }),
  closedAcceptsOrders: defineSetting({
    key: 'shop.hours.closed_accepts_orders',
    group: HOURS,
    title: 'Yopiq vaqtda ham buyurtma olinsin (oldindan buyurtma)',
    hint: "O'chiq bo'lsa, ish vaqtidan tashqari xaridor buyurtma bera olmaydi.",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  kitchenShowNew: defineSetting({
    key: 'shop.kitchen.show_new',
    group: HOURS,
    title: 'Oshxona ekranida yangi (qabul qilinmagan) buyurtmalar ham koʻrinsin',
    hint: "O'chiq bo'lsa, oshxona faqat qabul qilingan buyurtmalarni ko'radi.",
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
  }),
  weightMaxOverPercent: defineSetting({
    key: 'shop.weight.max_over_percent',
    group: GROUP,
    title: 'Tortilgan tovar buyurtmadan necha foiz koʻp boʻlishi mumkin',
    hint: "Masalan 1 kg buyurtma qilingan, 10% bo'lsa 1,1 kg gacha xaridordan so'ramasdan tortiladi. Undan ko'pga xodim xaridor roziligini belgilaydi. Kam tortilsa, summa kamayadi.",
    schema: z.number().int().min(0).max(1000),
    defaultValue: 10,
    scopes: ['region', 'organization', 'store'],
    merchantEditable: true,
    unit: 'percent',
  }),
} as const;

export const shopSettingDefinitions = Object.values(SHOP_SETTINGS);
