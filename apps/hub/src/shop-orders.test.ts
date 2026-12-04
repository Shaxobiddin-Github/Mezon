import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HubCloudStatusDto, ShopOrderDto } from '@mezon/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HubShopOrdersService } from './shop-orders-service.js';

const ORG = '01890000-0000-7000-8000-000000000001';
const ORDER = '01890000-0000-7000-8000-0000000000a1';

const order = (status: ShopOrderDto['status']): ShopOrderDto => ({
  id: ORDER,
  orderNo: 7,
  customerName: 'Aziz',
  customerPhone: '+998901112233',
  fulfilment: 'delivery',
  address: 'Chilonzor',
  note: null,
  status,
  total: '1000000',
  createdAtMs: '1',
  updatedAtMs: '1',
  lines: [
    {
      productId: '01890000-0000-7000-8000-0000000000b1',
      name: 'Non',
      unit: 'dona',
      qty: '2000',
      price: '500000',
      total: '1000000',
    },
  ],
});

/** A tiny cloud: keeps the order's status, refuses with 409 a move that does not fit. */
function fakeCloud() {
  const state = { status: 'new' as ShopOrderDto['status'], up: true, posts: [] as string[] };
  const next: Record<string, string[]> = {
    new: ['accepted', 'cancelled'],
    accepted: ['ready', 'cancelled'],
    ready: ['done', 'cancelled'],
  };
  const json = (code: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status: code,
      headers: { 'content-type': 'application/json' },
    });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    await Promise.resolve();
    if (!state.up) throw new TypeError('fetch failed');
    const u = new URL(url);
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body as string) as { status?: string; courier?: unknown };
      state.posts.push(`${u.pathname} ${JSON.stringify(body)}`);
      if (u.pathname.endsWith('/weights')) {
        return json(200, { order: order(state.status) });
      }
      if (u.pathname.endsWith('/status')) {
        if (!(next[state.status] ?? []).includes(body.status ?? '')) {
          return json(409, { code: 'ORDER_INVALID_TRANSITION' });
        }
        state.status = body.status as ShopOrderDto['status'];
        return json(200, { order: order(state.status) });
      }
      return json(200, {
        order: { ...order(state.status), courierName: 'Sardor' },
        courierPath: `/kuryer/non-uyi/${ORDER}?t=abcdefghijklmnopqrstuvwx`,
      });
    }
    return json(200, {
      enabled: true,
      pollSeconds: 15,
      orders: [order(state.status)],
      serverNowMs: '1',
    });
  }) as typeof fetch;
  return { state, fetchFn };
}

describe('HubShopOrdersService (stage 4: shop orders at the kassa, offline queue)', () => {
  let dir: string;
  let paired: HubCloudStatusDto['status'];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-orders-'));
    paired = 'paired';
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const make = (fetchFn: typeof fetch) =>
    new HubShopOrdersService({
      cloud: {
        getStatus: () =>
          Promise.resolve({
            status: paired,
            cloudUrl: 'https://guzar.test',
            organizationId: paired === 'paired' ? ORG : null,
            storeId: null,
            pairedAtMs: null,
            lastSyncAtMs: null,
          }),
        getDecryptedToken: () => Promise.resolve('device-token'),
      },
      cachePath: path.join(dir, 'shop-orders.json'),
      nowMs: () => 1_000n,
      fetchFn,
    });

  it('keeps the list and the cashier steps through an internet gap, then sends them in order', async () => {
    const cloud = fakeCloud();
    const svc = make(cloud.fetchFn);
    expect(await svc.refresh()).toBe(true);
    expect((await svc.getView()).orders.map((o) => o.status)).toEqual(['new']);

    cloud.state.up = false;
    await svc.enqueue({ orderId: ORDER, kind: 'status', status: 'accepted' });
    await svc.enqueue({ orderId: ORDER, kind: 'status', status: 'ready' });
    const offline = await svc.getView();
    expect(offline).toMatchObject({ online: false, pendingSteps: 2 });
    expect(offline.orders[0]).toMatchObject({ status: 'ready', pending: true });

    // A restart of the kassa keeps the queue (it lives in the file).
    const again = make(cloud.fetchFn);
    expect((await again.getView()).pendingSteps).toBe(2);

    cloud.state.up = true;
    expect(await again.refresh()).toBe(true);
    const view = await again.getView();
    expect(view).toMatchObject({ online: true, pendingSteps: 0, dropped: [] });
    expect(view.orders[0]).toMatchObject({ status: 'ready', pending: false });
    expect(cloud.state.posts.map((p) => p.split(' ')[1])).toEqual([
      '{"status":"accepted"}',
      '{"status":"ready"}',
    ]);
  });

  it('a step the cloud refuses (order changed elsewhere) is dropped and shown, the rest goes on', async () => {
    const cloud = fakeCloud();
    const svc = make(cloud.fetchFn);
    await svc.refresh();
    cloud.state.up = false;
    await svc.enqueue({ orderId: ORDER, kind: 'status', status: 'accepted' });
    cloud.state.status = 'cancelled'; // the owner cancelled it in the cabinet meanwhile
    await svc.enqueue({ orderId: ORDER, kind: 'courier', courier: { name: 'Sardor' } });
    cloud.state.up = true;
    await svc.refresh();
    const view = await svc.getView();
    expect(view.pendingSteps).toBe(0);
    expect(view.dropped.map((d) => d.code)).toEqual(['ORDER_INVALID_TRANSITION']);
    expect(view.orders[0]).toMatchObject({
      status: 'cancelled',
      courierLink: `https://guzar.test/kuryer/non-uyi/${ORDER}?t=abcdefghijklmnopqrstuvwx`,
    });
    svc.clearDropped();
    expect((await svc.getView()).dropped).toEqual([]);
  });

  it('weighed quantities wait offline and show at once on the kassa', async () => {
    const cloud = fakeCloud();
    const svc = make(cloud.fetchFn);
    await svc.refresh();
    cloud.state.up = false;
    const lineId = '01890000-0000-7000-8000-0000000000c1';
    const base = order('new');
    // The cached order has a line id (as the cloud sends it).
    fs.writeFileSync(
      path.join(dir, 'shop-orders.json'),
      JSON.stringify({
        ...JSON.parse(fs.readFileSync(path.join(dir, 'shop-orders.json'), 'utf8')),
        orders: [{ ...base, lines: [{ ...base.lines[0], id: lineId, unit: 'kg' }] }],
      }),
    );
    const view = await svc.enqueue({
      orderId: ORDER,
      kind: 'weights',
      weights: [{ lineId, qty: '2300' }],
      allowOver: true,
    });
    expect(view.orders[0]?.lines[0]).toMatchObject({
      qty: '2300',
      orderedQty: '2000',
      weighed: true,
    });
    cloud.state.up = true;
    await svc.refresh();
    expect(cloud.state.posts).toEqual([
      `/api/v1/devices/shop-orders/${ORDER}/weights {"lines":[{"lineId":"${lineId}","qty":"2300"}],"allowOver":true}`,
    ]);
  });

  it('an unknown order is refused; an unpaired hub shows nothing', async () => {
    const cloud = fakeCloud();
    const svc = make(cloud.fetchFn);
    await svc.refresh();
    await expect(
      svc.enqueue({
        orderId: '01890000-0000-7000-8000-0000000000ff',
        kind: 'status',
        status: 'accepted',
      }),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
    paired = 'unpaired';
    expect(await svc.getView()).toMatchObject({ state: 'unpaired', orders: [] });
    expect(await svc.refresh()).toBe(false);
  });
});
