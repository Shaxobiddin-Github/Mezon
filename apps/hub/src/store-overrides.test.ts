import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoginResponseSchema } from '@mezon/contracts';
import type { PinHasher } from '@mezon/domain';
import { FixedClock, SeededRandomSource } from '@mezon/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubServer } from './index.js';

const HOST = '127.0.0.1:47882';
const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

async function boot(seed: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-branch-price-'));
  dirs.push(dir);
  const hub = await createHubServer({
    dbPath: path.join(dir, 'hub.db'),
    port: 47882,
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

type Override = { productId: string; variantId: string | null; salePrice: string | null };

describe('branch prices and availability over the hub API', () => {
  it('the branch price wins in the cart; clearing it brings the organization price back', async () => {
    const env = await boot(9301);
    try {
      const created = await env.call(env.owner, 'POST', '/products', {
        name: 'Non',
        unit: 'dona',
        salePrice: '500000',
      });
      expect(created.statusCode, created.body).toBe(201);
      const productId = created.json<{ product: { id: string } }>().product.id;

      const denied = await env.call(env.cashier, 'PUT', `/products/${productId}/store-override`, {
        salePrice: '450000',
        isAvailable: true,
      });
      expect(denied.statusCode).toBe(403);
      const negative = await env.call(env.owner, 'PUT', `/products/${productId}/store-override`, {
        salePrice: '-1',
        isAvailable: true,
      });
      expect(negative.statusCode).toBe(400);

      const set = await env.call(env.owner, 'PUT', `/products/${productId}/store-override`, {
        salePrice: '450000',
        isAvailable: true,
      });
      expect(set.statusCode, set.body).toBe(200);
      expect(set.json<{ override: Override }>().override).toMatchObject({
        productId,
        variantId: null,
        salePrice: '450000',
      });
      const listed = (await env.call(env.cashier, 'GET', '/catalog/store-overrides')).json<{
        overrides: Override[];
      }>();
      expect(listed.overrides).toHaveLength(1);

      await env.call(env.cashier, 'POST', '/shifts/open', {
        clientRequestId: '01950000-0000-7000-8000-1700000000e1',
        openingCash: '0',
      });
      const cartId = (await env.call(env.cashier, 'POST', '/carts', {})).json<{
        cart: { id: string };
      }>().cart.id;
      const added = await env.call(env.cashier, 'POST', `/carts/${cartId}/lines`, {
        kind: 'catalog',
        productId,
        qty: '2000',
      });
      expect(added.statusCode, added.body).toBe(201);
      expect(added.json<{ cart: { totalFinal: string } }>().cart.totalFinal).toBe('900000');

      // Clearing: the cart shows a price warning and a refresh takes the organization price.
      const cleared = await env.call(env.owner, 'PUT', `/products/${productId}/store-override`, {
        salePrice: null,
        isAvailable: true,
      });
      expect(cleared.json<{ override: Override | null }>().override).toBeNull();
      const refreshed = await env.call(env.cashier, 'POST', `/carts/${cartId}/refresh-prices`, {});
      expect(refreshed.statusCode, refreshed.body).toBe(200);
      expect(refreshed.json<{ cart: { totalFinal: string } }>().cart.totalFinal).toBe('1000000');
      expect(
        (await env.call(env.cashier, 'GET', '/catalog/store-overrides')).json<{
          overrides: Override[];
        }>().overrides,
      ).toHaveLength(0);
    } finally {
      await env.hub.close();
    }
  });

  it('a variant price at the branch wins over the variant and product prices', async () => {
    const env = await boot(9302);
    try {
      const created = await env.call(env.owner, 'POST', '/products', {
        name: 'Futbolka',
        unit: 'dona',
        salePrice: '10000000',
        hasVariants: true,
      });
      const productId = created.json<{ product: { id: string } }>().product.id;
      const variant = await env.call(env.owner, 'POST', `/products/${productId}/variants`, {
        name: 'XL',
        salePrice: '12000000',
      });
      expect(variant.statusCode, variant.body).toBe(201);
      const variantId = variant.json<{ variant: { id: string } }>().variant.id;
      const foreign = await env.call(env.owner, 'PUT', `/products/${productId}/store-override`, {
        variantId: '01950000-0000-7000-8000-000000000999',
        salePrice: '1',
        isAvailable: true,
      });
      expect(foreign.statusCode).toBe(404);
      const set = await env.call(env.owner, 'PUT', `/products/${productId}/store-override`, {
        variantId,
        salePrice: '11000000',
        isAvailable: false,
      });
      expect(set.statusCode, set.body).toBe(200);
      await env.call(env.cashier, 'POST', '/shifts/open', {
        clientRequestId: '01950000-0000-7000-8000-1700000000e2',
        openingCash: '0',
      });
      const cartId = (await env.call(env.cashier, 'POST', '/carts', {})).json<{
        cart: { id: string };
      }>().cart.id;
      const added = await env.call(env.cashier, 'POST', `/carts/${cartId}/lines`, {
        kind: 'catalog',
        productId,
        variantId,
        qty: '1000',
      });
      expect(added.statusCode, added.body).toBe(201);
      // "Not available" is about the online shop; the kassa still sells at the branch price.
      expect(added.json<{ cart: { totalFinal: string } }>().cart.totalFinal).toBe('11000000');
    } finally {
      await env.hub.close();
    }
  });
});
