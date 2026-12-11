import type { BusinessModule, BusinessModuleInfoDto } from '@mezon/contracts';

/**
 * Stage 10: what each module is and which cabinet sections it opens. A module is code (the
 * features of the V2 stages), so this list lives next to the code; business TYPES are data the
 * platform edits in its panel. Sections that no module names (receipts, products, stock,
 * devices, reports, settings …) are always shown.
 */
export const MODULE_CATALOG: readonly BusinessModuleInfoDto[] = [
  m('goods_stock', 'Tovar va qoldiq', 'Товары и остатки', ['stock']),
  m('weight_goods', 'Vaznli tovar (onlayn tortish)', 'Весовой товар', ['shop']),
  m('prepared_food', 'Tayyor ovqat (menyu, qoʻshimchalar)', 'Готовая еда (меню)', ['shop']),
  m('kitchen', 'Oshxona ekrani (KDS)', 'Экран кухни (KDS)', ['kitchen']),
  m('food_court', 'Ovqat markazi', 'Фуд-корт', ['kitchen']),
  m('pharmacy', 'Dorixona (retsept qoidalari)', 'Аптека (рецепты)', ['shop']),
  m('licensed_goods', 'Litsenziyali tovarlar', 'Лицензируемые товары', ['shop']),
  m('booking', 'Xizmatga yozilish', 'Запись на услуги', ['booking']),
  m('table_booking', 'Stol band qilish', 'Бронь столов', ['booking']),
  m('delivery', 'Yetkazib berish', 'Доставка', ['shop']),
  m('pickup', 'Olib ketish', 'Самовывоз', ['shop']),
  m('own_couriers', 'Oʻz kuryerlari', 'Свои курьеры', ['shop']),
  m('b2b', 'Ulgurji xaridorlar (B2B)', 'Оптовые покупатели (B2B)', ['shop']),
  m('custom_order', 'Buyurtma asosida ish', 'Работа под заказ', ['shop']),
];

function m(
  key: BusinessModule,
  uz: string,
  ru: string,
  cabinetTabs: readonly string[],
): BusinessModuleInfoDto {
  return { key, name: { 'uz-Latn': uz, ru }, cabinetTabs: [...cabinetTabs] };
}
