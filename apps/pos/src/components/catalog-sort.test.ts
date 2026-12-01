import type { ProductSummaryDto } from '@mezon/contracts';
import { describe, expect, it } from 'vitest';
import { sortProducts } from './CatalogScreen.js';

const p = (name: string, price: string, created: string) =>
  ({ id: name, name, salePrice: price, createdAtMs: created }) as unknown as ProductSummaryDto;

const list = [
  p('Non', '500000', '3'),
  p('asal', '6000000', '1'),
  p('Banan', '2200000', '2'),
  p('Choy 10', '500000', '4'),
  p('Choy 9', '900000', '5'),
];
const names = (xs: readonly ProductSummaryDto[]) => xs.map((x) => x.name);

describe('C31 catalog sorting', () => {
  it('sorts by name (case-insensitive, numbers in natural order) both ways', () => {
    expect(names(sortProducts(list, 'name'))).toEqual([
      'asal',
      'Banan',
      'Choy 9',
      'Choy 10',
      'Non',
    ]);
    expect(names(sortProducts(list, 'name_desc'))).toEqual([
      'Non',
      'Choy 10',
      'Choy 9',
      'Banan',
      'asal',
    ]);
  });

  it('sorts by price as whole numbers; equal prices keep the name order', () => {
    expect(names(sortProducts(list, 'price'))).toEqual([
      'Choy 10',
      'Non',
      'Choy 9',
      'Banan',
      'asal',
    ]);
    expect(names(sortProducts(list, 'price_desc'))).toEqual([
      'asal',
      'Banan',
      'Choy 9',
      'Choy 10',
      'Non',
    ]);
  });

  it('puts the newest first and never changes the input', () => {
    const before = names(list);
    expect(names(sortProducts(list, 'new'))).toEqual(['Choy 9', 'Choy 10', 'Non', 'Banan', 'asal']);
    expect(names(list)).toEqual(before);
  });
});
