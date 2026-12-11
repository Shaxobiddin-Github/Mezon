import type { PublicShopProductDto } from '@mezon/contracts';
import { describe, expect, it } from 'vitest';
import {
  MAX_QTY_MILLI,
  bumpQty,
  cartMinAge,
  pickupOnlyLines,
  cartLines,
  cartTotal,
  categoryCounts,
  filterProducts,
  formatPhoneInput,
  isValidPhone,
  lineTotal,
  sortProducts,
  wholesalePrice,
} from './shop-logic.js';

const p = (
  id: string,
  name: string,
  price: string,
  extra: Partial<PublicShopProductDto> = {},
): PublicShopProductDto => ({
  id,
  name,
  unit: 'dona',
  price,
  category: 'Ichimlik',
  available: true,
  image: null,
  ...extra,
});

const LIST = [
  p('1', 'Coca-Cola 1 l', '1200000'),
  p('2', 'Olma', '1500000', { unit: 'kg', category: 'Meva' }),
  p('3', 'Choy qora', '900000', { available: false }),
  p('4', 'Banan', '2200000', { unit: 'kg', category: 'Meva' }),
];
const NO_FILTER = { category: null, search: '', onlyAvailable: false, onlyIds: null };

describe('C33 shop logic', () => {
  it('filters by category, stock, favourites and every search word', () => {
    expect(filterProducts(LIST, { ...NO_FILTER, category: 'Meva' }).map((x) => x.id)).toEqual([
      '2',
      '4',
    ]);
    expect(filterProducts(LIST, { ...NO_FILTER, onlyAvailable: true }).map((x) => x.id)).toEqual([
      '1',
      '2',
      '4',
    ]);
    expect(
      filterProducts(LIST, { ...NO_FILTER, onlyIds: new Set(['3', '4']) }).map((x) => x.id),
    ).toEqual(['3', '4']);
    // words in any order, any case; the category name also matches
    expect(filterProducts(LIST, { ...NO_FILTER, search: '  1 L  coca ' }).map((x) => x.id)).toEqual(
      ['1'],
    );
    expect(filterProducts(LIST, { ...NO_FILTER, search: 'meva' }).map((x) => x.id)).toEqual([
      '2',
      '4',
    ]);
  });

  it('matches every apostrophe form the same', () => {
    const list = [p('9', 'Oʻrik quritilgan', '100')];
    expect(filterProducts(list, { ...NO_FILTER, search: "o'rik" })).toHaveLength(1);
    expect(filterProducts(list, { ...NO_FILTER, search: 'o‘rik' })).toHaveLength(1);
  });

  it('sorts by price both ways and by name, sold-out goods last, input untouched', () => {
    const before = LIST.map((x) => x.id);
    expect(sortProducts(LIST, 'cheap').map((x) => x.id)).toEqual(['1', '2', '4', '3']);
    expect(sortProducts(LIST, 'expensive').map((x) => x.id)).toEqual(['4', '2', '1', '3']);
    expect(sortProducts(LIST, 'name').map((x) => x.id)).toEqual(['4', '1', '2', '3']);
    expect(sortProducts(LIST, 'default').map((x) => x.id)).toEqual(['1', '2', '4', '3']);
    expect(LIST.map((x) => x.id)).toEqual(before);
  });

  it('counts goods per category in first-seen order', () => {
    expect(categoryCounts(LIST)).toEqual([
      { name: 'Ichimlik', count: 2 },
      { name: 'Meva', count: 2 },
    ]);
  });

  it('steps one piece or half a kilo, removes at zero and caps a line', () => {
    let cart = bumpQty({}, LIST[1], 1);
    expect(cart).toEqual({ '2': 500 });
    cart = bumpQty(cart, LIST[0], 1);
    expect(cart['1']).toBe(1000);
    cart = bumpQty(cart, LIST[1], -1);
    expect(cart['2']).toBeUndefined();
    expect(bumpQty({ '1': MAX_QTY_MILLI }, LIST[0], 1)['1']).toBe(MAX_QTY_MILLI);
  });

  it('prices lines in whole tiyin and drops goods no longer on the page', () => {
    expect(lineTotal('1500000', 1500)).toBe(2250000n);
    expect(lineTotal('333', 500)).toBe(167n); // 166.5 rounds half up
    const byId = new Map(LIST.map((x) => [x.id, x]));
    const lines = cartLines({ '1': 2000, '2': 1500, gone: 1000 }, byId);
    expect(lines.map((l) => l.product.id)).toEqual(['1', '2']);
    expect(cartTotal(lines)).toBe(2400000n + 2250000n);
  });

  it('formats the phone as typed and accepts only a full Uzbek number', () => {
    expect(formatPhoneInput('')).toBe('+998');
    expect(formatPhoneInput('901234567')).toBe('+998 90 123 45 67');
    expect(formatPhoneInput('+998 (90) 123-45-67 999')).toBe('+998 90 123 45 67');
    expect(isValidPhone('+998 90 123 45 67')).toBe(true);
    expect(isValidPhone('+998 90 123 45')).toBe(false);
    expect(isValidPhone('+7 912 345 67 89')).toBe(false);
  });

  it('sale rules: the step and minimum drive "+" and "−"; age and pickup-only are found', () => {
    const wine = {
      ...LIST[0],
      id: 'w',
      qtyStep: '2000',
      minQty: '4000',
      minAge: 18,
      deliveryAllowed: false,
    };
    let cart = bumpQty({}, wine, 1);
    expect(cart.w).toBe(4000);
    cart = bumpQty(cart, wine, 1);
    expect(cart.w).toBe(6000);
    cart = bumpQty(cart, wine, -1);
    cart = bumpQty(cart, wine, -1);
    expect(cart.w).toBeUndefined();
    const line = (product: PublicShopProductDto, qty: number) => ({
      key: product.id,
      product,
      options: [],
      unitPrice: product.price,
      qty,
      total: 0n,
    });
    const lines = [line(wine, 4000), line(LIST[1], 1000)];
    expect(cartMinAge(lines)).toBe(18);
    expect(pickupOnlyLines(lines).map((l) => l.product.id)).toEqual(['w']);
  });

  it('stage 9: a wholesale tier counts the product across lines (as the server does)', () => {
    const w = p('w', 'Shakar', '1000000', {
      wholesaleTiers: [
        { minQty: '5000', price: '800000' },
        { minQty: '10000', price: '700000' },
      ],
    });
    expect(wholesalePrice(w, 4000)).toBe('1000000');
    expect(wholesalePrice(w, 5000)).toBe('800000');
    expect(wholesalePrice(w, 12000)).toBe('700000');
    const byId = new Map([[w.id, w]]);
    const lines = cartLines({ w: 3000, 'w|x': 2000 }, byId);
    // 'w|x' drops out (unknown option); only 3 left, no tier.
    expect(lines.map((l) => l.unitPrice)).toEqual(['1000000']);
    expect(cartTotal(cartLines({ w: 6000 }, byId))).toBe(4_800_000n);
  });
});
