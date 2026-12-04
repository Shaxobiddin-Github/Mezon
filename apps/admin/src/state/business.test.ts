import { describe, expect, it } from 'vitest';
import { hiddenTabs } from './business.js';

const catalog = [
  { key: 'goods_stock', cabinetTabs: ['stock'] },
  { key: 'kitchen', cabinetTabs: ['kitchen'] },
  { key: 'booking', cabinetTabs: ['booking'] },
  { key: 'delivery', cabinetTabs: ['shop'] },
  { key: 'pickup', cabinetTabs: ['shop'] },
] as const;

describe('stage 10: cabinet sections follow the modules', () => {
  it('hides what no switched-on module opens; shows everything without a business type', () => {
    expect([...hiddenTabs(null, catalog)]).toEqual([]);
    expect([...hiddenTabs({ modules: ['booking'] }, catalog)].sort()).toEqual([
      'kitchen',
      'shop',
      'stock',
    ]);
    expect([...hiddenTabs({ modules: ['goods_stock', 'pickup'] }, catalog)].sort()).toEqual([
      'booking',
      'kitchen',
    ]);
    expect([...hiddenTabs({ modules: ['booking'] }, [])]).toEqual([]);
  });
});
