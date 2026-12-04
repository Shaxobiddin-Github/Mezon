import type { HubShopOrderDto } from '@mezon/contracts';
import { describe, expect, it } from 'vitest';
import { nextSteps, sortShopOrders } from './ShopOrdersPage.js';

const o = (
  id: string,
  status: HubShopOrderDto['status'],
  createdAtMs: string,
): HubShopOrderDto => ({
  id,
  orderNo: Number(id),
  customerName: 'A',
  customerPhone: '+998901112233',
  fulfilment: 'pickup',
  address: null,
  note: null,
  status,
  total: '0',
  createdAtMs,
  updatedAtMs: createdAtMs,
  lines: [],
  pending: false,
  courierLink: null,
});

describe('shop orders at the kassa', () => {
  it('offers only the steps that fit the status', () => {
    expect(nextSteps('new')).toEqual(['accepted', 'cancelled']);
    expect(nextSteps('ready')).toEqual(['done', 'cancelled']);
    expect(nextSteps('done')).toEqual([]);
  });

  it('puts open orders first, newest on top', () => {
    const sorted = sortShopOrders([
      o('1', 'done', '5'),
      o('2', 'new', '1'),
      o('3', 'accepted', '3'),
    ]);
    expect(sorted.map((x) => x.id)).toEqual(['3', '2', '1']);
  });
});
