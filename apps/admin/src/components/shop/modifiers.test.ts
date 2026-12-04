import type { PublicShopProductDto } from '@mezon/contracts';
import { describe, expect, it } from 'vitest';
import { kitchenTimer } from '../KitchenView.js';
import { minutesToTime, slugId, timeToMinutes } from '../MenuEditor.js';
import {
  bumpQty,
  cartKey,
  cartLines,
  choiceValid,
  parseCartKey,
  priceWith,
  productQty,
  toggleOption,
} from './shop-logic.js';

const plov: PublicShopProductDto = {
  id: 'p1',
  name: 'Osh',
  unit: 'dona',
  price: '3000000',
  category: null,
  available: true,
  modifierGroups: [
    {
      id: 'size',
      name: 'Hajmi',
      min: 1,
      max: 1,
      options: [
        { id: 'half', name: 'Yarim', price: '0', available: true },
        { id: 'full', name: 'Toʻliq', price: '1000000', available: true },
      ],
    },
    {
      id: 'extra',
      name: 'Qoʻshimcha',
      min: 0,
      max: 2,
      options: [
        { id: 'egg', name: 'Tuxum', price: '300000', available: true },
        { id: 'meat', name: 'Goʻsht', price: '1500000', available: false },
        { id: 'salad', name: 'Salat', price: '500000', available: true },
      ],
    },
  ],
};

describe('stage 5: dishes with modifiers on the shop page', () => {
  it('chooses: one size swaps, extras toggle up to their max', () => {
    let c = toggleOption(plov, [], 'size', 'half');
    c = toggleOption(plov, c, 'size', 'full');
    expect(c).toEqual(['full']);
    c = toggleOption(plov, c, 'extra', 'egg');
    c = toggleOption(plov, c, 'extra', 'salad');
    expect(toggleOption(plov, c, 'extra', 'meat')).toEqual(c); // max 2 reached
    expect(choiceValid(plov, c)).toBe(true);
    expect(choiceValid(plov, ['egg'])).toBe(false); // size missing
    expect(choiceValid(plov, ['half', 'meat'])).toBe(false); // ran out
    expect(priceWith(plov, c)).toBe('4800000');
  });

  it('a different choice is its own cart line, priced with its options', () => {
    const a = cartKey('p1', ['full', 'egg']);
    expect(a).toBe(cartKey('p1', ['egg', 'full']));
    expect(parseCartKey(a)).toEqual({ productId: 'p1', options: ['egg', 'full'] });
    let cart = bumpQty({}, plov, 1, a);
    cart = bumpQty(cart, plov, 1, a);
    cart = bumpQty(cart, plov, 1, cartKey('p1', ['half']));
    const lines = cartLines(cart, new Map([['p1', plov]]));
    expect(lines.map((l) => [l.unitPrice, l.qty, l.total.toString()])).toEqual([
      ['4300000', 2000, '8600000'],
      ['3000000', 1000, '3000000'],
    ]);
    expect(lines[0]?.options.map((o) => o.name)).toEqual(['Tuxum', 'Toʻliq']);
    expect(productQty(cart, 'p1')).toBe(3000);
    // An option the merchant removed drops the line.
    expect(cartLines({ 'p1|gone': 1000 }, new Map([['p1', plov]]))).toEqual([]);
  });

  it('menu editor and kitchen helpers', () => {
    expect(timeToMinutes('09:30')).toBe(570);
    expect(timeToMinutes('24:00')).toBe(1440);
    expect(timeToMinutes('25:00')).toBeNull();
    expect(minutesToTime(570)).toBe('09:30');
    expect(slugId('Katta pishloq', new Set(['katta-pishloq']))).toBe('katta-pishloq-2');
    const order = { createdAtMs: '0', lines: [{ productId: 'p1' }, { productId: 'p2' }] } as never;
    expect(kitchenTimer(order, (id) => (id === 'p1' ? 15 : null), 20 * 60_000)).toEqual({
      waited: 20,
      late: true,
    });
    expect(kitchenTimer(order, () => null, 20 * 60_000).late).toBe(false);
  });
});
