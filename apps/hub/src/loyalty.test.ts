import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoginResponseSchema } from '@mezon/contracts';
import type { PinHasher } from '@mezon/domain';
import { FixedClock, SeededRandomSource } from '@mezon/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { demoBarcode } from './demo-catalog.js';
import { createHubServer } from './index.js';

const HOST = '127.0.0.1:47885';
const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

async function boot(seed: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-loyal-'));
  dirs.push(dir);
  const hub = await createHubServer({
    dbPath: path.join(dir, 'hub.db'),
    port: 47885,
    logLevel: 'silent',
    clock: new FixedClock(1_771_000_000_000n),
    random: new SeededRandomSource(seed),
    pinHasher: fastHasher,
  });
  const h = (t?: string) => (t ? { host: HOST, authorization: `Bearer ${t}` } : { host: HOST });
  await hub.app.inject({
    method: 'POST',
    url: '/setup',
    headers: h(),
    payload: { owner: { fullName: 'Egasi', username: 'owner', pin: '849201' } },
  });
  const login = async (username: string, pin: string) =>
    LoginResponseSchema.parse(
      (
        await hub.app.inject({
          method: 'POST',
          url: '/auth/login',
          headers: h(),
          payload: { username, pin },
        })
      ).json(),
    ).token;
  const owner = await login('owner', '849201');
  await hub.app.inject({
    method: 'POST',
    url: '/users',
    headers: h(owner),
    payload: { fullName: 'Menejer', username: 'mgr', role: 'manager', pin: '739104' },
  });
  await hub.app.inject({
    method: 'POST',
    url: '/users',
    headers: h(owner),
    payload: { fullName: 'Kassir', username: 'kassa', role: 'cashier', pin: '615283' },
  });
  const call = (token: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    hub.app.inject({ method, url, headers: h(token), ...(payload ? { payload } : {}) });
  return {
    hub,
    owner,
    manager: await login('mgr', '739104'),
    cashier: await login('kassa', '615283'),
    call,
  };
}

type Sale = { id: string; totalFinal: string; lines: { id: string }[] };

describe('C25 bonus points over the hub API', () => {
  it('earn on paid money, spend within limits, give back on void and on return', async () => {
    const env = await boot(9401);
    try {
      expect((await env.call(env.owner, 'POST', '/settings/demo-catalog')).statusCode).toBe(200);
      const bobur = (await env.call(env.owner, 'GET', '/customers'))
        .json<{
          items: { id: string; fullName: string }[];
        }>()
        .items.find((c) => c.fullName === 'Aliyev Bobur');
      expect(bobur).toBeDefined();
      const customerId = bobur?.id ?? '';
      const points = async () =>
        (await env.call(env.cashier, 'GET', `/customers/${customerId}/loyalty`)).json<{
          balance: string;
        }>().balance;
      expect(
        (
          await env.call(env.cashier, 'POST', '/shifts/open', {
            clientRequestId: '01950000-0000-7000-8000-1700000000f1',
            openingCash: '0',
          })
        ).statusCode,
      ).toBe(201);

      let seq = 0;
      const req = () => `01950000-0000-7000-8000-17000000${String(++seq).padStart(4, '0')}`;
      const sell = async (bonus?: string) => {
        const cartId = (await env.call(env.cashier, 'POST', '/carts', {})).json<{
          cart: { id: string };
        }>().cart.id;
        const add = await env.call(env.cashier, 'POST', `/carts/${cartId}/lines`, {
          kind: 'scan',
          barcode: demoBarcode(1, 1),
          qty: '2000',
        });
        const total = BigInt(add.json<{ cart: { totalFinal: string } }>().cart.totalFinal);
        const due = (total - BigInt(bonus ?? '0')).toString();
        return env.call(env.cashier, 'POST', `/carts/${cartId}/complete`, {
          clientRequestId: req(),
          expectedTotal: due,
          customerId,
          payments: [{ method: 'cash', tenderedAmount: due }],
          ...(bonus !== undefined ? { bonusRedeem: bonus } : {}),
        });
      };

      // the program is off: no points, and spending is refused
      const off = await sell('100');
      expect(off.statusCode).toBe(409);
      expect(off.json<{ error: { code: string } }>().error.code).toBe('LOYALTY_DISABLED');

      // only the owner changes the rules
      const rules = { enabled: true, earnBp: 100, maxRedeemBp: 5000 };
      expect((await env.call(env.manager, 'PUT', '/settings/loyalty', rules)).statusCode).toBe(403);
      expect((await env.call(env.owner, 'PUT', '/settings/loyalty', rules)).statusCode).toBe(200);

      // sale A: 2 patir = 10 000 so'm paid -> 1 % = 100 so'm of points
      const a = await sell();
      expect(a.statusCode, a.body).toBe(200);
      const saleA = a.json<{ sale: Sale }>().sale;
      expect(saleA.totalFinal).toBe('1000000');
      expect(await points()).toBe('10000');

      // more points than the customer has -> refused, nothing written
      const greedy = await sell('20000');
      expect(greedy.statusCode).toBe(409);
      expect(greedy.json<{ error: { code: string } }>().error.code).toBe('LOYALTY_NOT_ENOUGH');
      expect(await points()).toBe('10000');

      // sale B spends all 100 so'm; 9 900 so'm paid earns 99 so'm
      const b = await sell('10000');
      expect(b.statusCode, b.body).toBe(200);
      const saleB = b.json<{ sale: Sale }>().sale;
      expect(saleB.totalFinal).toBe('990000');
      expect(await points()).toBe('9900');

      // voiding B undoes both moves of B
      const v = await env.call(env.owner, 'POST', `/sales/${saleB.id}/void`, {
        clientRequestId: req(),
        reason: 'Xato chek',
      });
      expect(v.statusCode, v.body).toBe(200);
      expect(await points()).toBe('10000');

      // returning 1 of the 2 breads of A takes back half of what A earned
      const r = await env.call(env.owner, 'POST', `/sales/${saleA.id}/returns`, {
        clientRequestId: req(),
        reason: 'Qaytarildi',
        items: [{ saleLineId: saleA.lines[0]?.id, qty: '1000' }],
        payments: [{ method: 'cash', amount: '500000' }],
      });
      expect(r.statusCode, r.body).toBe(201);
      expect(await points()).toBe('5000');

      const card = (await env.call(env.cashier, 'GET', `/customers/${customerId}/loyalty`)).json<{
        settings: { enabled: boolean };
        recent: { entryType: string }[];
      }>();
      expect(card.settings.enabled).toBe(true);
      expect(card.recent.map((e) => e.entryType)).toContain('return_reverse');
    } finally {
      await env.hub.close();
    }
  });
});
