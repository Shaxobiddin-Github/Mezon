import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoginResponseSchema } from '@mezon/contracts';
import type { PinHasher } from '@mezon/domain';
import { FixedClock, SeededRandomSource } from '@mezon/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubServer } from './index.js';

const HOST = '127.0.0.1:47883';
const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

async function boot(seed: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-sale-rules-'));
  dirs.push(dir);
  const hub = await createHubServer({
    dbPath: path.join(dir, 'hub.db'),
    port: 47883,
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
    payload: { fullName: 'Kassir', username: 'kassa', role: 'cashier', pin: '739104' },
  });
  const call = (
    token: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ) => hub.app.inject({ method, url, headers: h(token), ...(payload ? { payload } : {}) });
  return { hub, owner, cashier: await login('kassa', '739104'), call };
}

const NONE = {
  minAge: null,
  prescriptionRequired: false,
  onlineSaleAllowed: true,
  deliveryAllowed: true,
  qtyStep: null,
  minQty: null,
  approxWeight: false,
  markingRequired: false,
  licenceKind: null,
};

describe('product sale rules over the hub API', () => {
  it('owner sets, lists and clears rules; cashier may read but not change; bad values are refused', async () => {
    const env = await boot(9401);
    try {
      const created = await env.call(env.owner, 'POST', '/products', {
        name: 'Vino',
        unit: 'dona',
        salePrice: '9000000',
      });
      expect(created.statusCode, created.body).toBe(201);
      const productId = created.json<{ product: { id: string } }>().product.id;
      const rules = {
        ...NONE,
        minAge: 18,
        deliveryAllowed: false,
        qtyStep: '1000',
        minQty: '2000',
        markingRequired: true,
        licenceKind: 'alcohol',
      };

      const denied = await env.call(env.cashier, 'PUT', `/products/${productId}/sale-rules`, rules);
      expect(denied.statusCode).toBe(403);
      const bad = await env.call(env.owner, 'PUT', `/products/${productId}/sale-rules`, {
        ...rules,
        minAge: 120,
      });
      expect(bad.statusCode).toBe(400);
      const zeroStep = await env.call(env.owner, 'PUT', `/products/${productId}/sale-rules`, {
        ...rules,
        qtyStep: '0',
      });
      expect(zeroStep.statusCode).toBe(400);

      const set = await env.call(env.owner, 'PUT', `/products/${productId}/sale-rules`, rules);
      expect(set.statusCode, set.body).toBe(200);
      expect(set.json()).toEqual({ rules: { productId, ...rules } });

      const listed = await env.call(env.cashier, 'GET', '/catalog/sale-rules');
      expect(listed.statusCode).toBe(200);
      expect(listed.json()).toEqual({ rules: [{ productId, ...rules }] });

      // Setting the same values again is a no-op; setting "no restriction" removes the row.
      const again = await env.call(env.owner, 'PUT', `/products/${productId}/sale-rules`, rules);
      expect(again.statusCode).toBe(200);
      const cleared = await env.call(env.owner, 'PUT', `/products/${productId}/sale-rules`, NONE);
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json()).toEqual({ rules: { productId, ...NONE } });
      const empty = await env.call(env.owner, 'GET', '/catalog/sale-rules');
      expect(empty.json()).toEqual({ rules: [] });

      const missing = await env.call(
        env.owner,
        'PUT',
        '/products/01890000-0000-7000-8000-000000000000/sale-rules',
        rules,
      );
      expect(missing.statusCode).toBe(404);
    } finally {
      await env.hub.close();
    }
  });
});
