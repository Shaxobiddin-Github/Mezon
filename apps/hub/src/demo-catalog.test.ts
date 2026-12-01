import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoginResponseSchema } from '@mezon/contracts';
import type { PinHasher } from '@mezon/domain';
import { FixedClock, SeededRandomSource } from '@mezon/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEMO_CATALOG,
  DEMO_CUSTOMERS,
  demoBarcode,
  demoPhoto,
  ean13CheckDigit,
} from './demo-catalog.js';
import { createHubServer } from './index.js';

const HOST = '127.0.0.1:47879';
const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

async function boot(seed: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-democat-'));
  dirs.push(dir);
  const hub = await createHubServer({
    dbPath: path.join(dir, 'hub.db'),
    port: 47879,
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
  const call = (
    token: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) => hub.app.inject({ method, url, headers: h(token), ...(payload ? { payload } : {}) });
  return { hub, owner, manager: await login('mgr', '739104'), call };
}

describe('C18 starter catalog data', () => {
  it('has 100 goods in 10 categories, unique names, positive prices and stock', () => {
    const all = DEMO_CATALOG.flatMap((c) => c.products);
    expect(DEMO_CATALOG).toHaveLength(10);
    expect(all).toHaveLength(100);
    expect(new Set(all.map((x) => x.name)).size).toBe(100);
    for (const x of all) {
      expect(x.priceSom).toBeGreaterThan(0);
      expect(x.stock).toBeGreaterThan(x.minStock);
      if (x.unit === 'dona') expect(Number.isInteger(x.stock)).toBe(true);
    }
    expect(DEMO_CUSTOMERS.length).toBeGreaterThan(0);
  });

  it('barcodes are valid in-store EAN-13 codes (prefix 200) and all different', () => {
    // A known EAN-13: 4006381333931
    expect(ean13CheckDigit('400638133393')).toBe(1);
    const codes = DEMO_CATALOG.flatMap((c, ci) =>
      c.products.map((_, pi) => demoBarcode(ci + 1, pi + 1)),
    );
    expect(new Set(codes).size).toBe(100);
    for (const code of codes) {
      expect(code).toMatch(/^200\d{10}$/);
      expect(Number(code[12])).toBe(ean13CheckDigit(code.slice(0, 12)));
    }
  });
});

// Loading 100 goods with photos takes a few seconds on a slow CI runner.
describe('POST /settings/demo-catalog', { timeout: 180_000 }, () => {
  it('owner loads 100 goods with stock and customers once; a scan finds a product', async () => {
    const env = await boot(9101);
    try {
      const r = await env.call(env.owner, 'POST', '/settings/demo-catalog');
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({
        categories: 10,
        products: 100,
        customers: DEMO_CUSTOMERS.length,
        photos: 100,
      });
      const stamps = (await env.call(env.owner, 'GET', '/catalog/image-stamps')).json<{
        images: unknown[];
      }>();
      expect(stamps.images).toHaveLength(100);

      const list = (await env.call(env.owner, 'GET', '/products?limit=1')).json<{
        total: number;
      }>();
      expect(list.total).toBe(100);

      const scan = await env.call(env.owner, 'GET', `/catalog/scan?code=${demoBarcode(1, 1)}`);
      expect(scan.statusCode, scan.body).toBe(200);
      expect(scan.body).toContain(DEMO_CATALOG[0]?.products[0]?.name ?? 'x');

      const balances = (await env.call(env.owner, 'GET', '/stock/balances')).body;
      expect(balances).toContain('60000'); // 60 patir non → 60 000 milli-units

      const customers = (await env.call(env.owner, 'GET', '/customers')).body;
      expect(customers).toContain(DEMO_CUSTOMERS[0]?.fullName ?? 'x');

      // second time: the catalog is no longer empty → refused, nothing doubled
      const again = await env.call(env.owner, 'POST', '/settings/demo-catalog');
      expect(again.statusCode).toBe(400);
      expect(
        (await env.call(env.owner, 'GET', '/products?limit=1')).json<{ total: number }>().total,
      ).toBe(100);
    } finally {
      await env.hub.close();
    }
  });

  it('C19: an unknown scanned code is reported with the code, and after linking it sells', async () => {
    const env = await boot(9103);
    try {
      expect((await env.call(env.owner, 'POST', '/settings/demo-catalog')).statusCode).toBe(200);
      const shift = await env.call(env.owner, 'POST', '/shifts/open', {
        clientRequestId: '01950000-0000-7000-8000-1700000000c1',
        openingCash: '0',
      });
      expect(shift.statusCode, shift.body).toBe(201);
      const cart = (await env.call(env.owner, 'POST', '/carts', {})).json<{
        cart: { id: string };
      }>().cart;
      const realCode = '8048158040006';
      const scan = () =>
        env.call(env.owner, 'POST', `/carts/${cart.id}/lines`, {
          kind: 'scan',
          barcode: realCode,
          qty: '1000',
        });

      const missing = await scan();
      expect(missing.statusCode).toBe(404);
      expect(
        missing.json<{ error: { code: string; details?: { barcode?: string } } }>().error,
      ).toMatchObject({ code: 'BARCODE_NOT_FOUND', details: { barcode: realCode } });

      // the owner links the code to "Non (patir)" from the sale screen
      const products = (await env.call(env.owner, 'GET', '/products?q=patir')).json<{
        products: { id: string; name: string }[];
      }>().products;
      const patir = products.find((p) => p.name === DEMO_CATALOG[0]?.products[0]?.name);
      expect(patir).toBeDefined();
      const link = await env.call(env.owner, 'POST', `/products/${patir?.id ?? ''}/barcodes`, {
        barcode: realCode,
      });
      expect(link.statusCode, link.body).toBe(201);

      const sold = await scan();
      expect(sold.statusCode, sold.body).toBe(201);
      expect(sold.body).toContain(patir?.name ?? 'x');
    } finally {
      await env.hub.close();
    }
  });

  it('C29: every starter good has a small real WebP photo', () => {
    for (const [ci, category] of DEMO_CATALOG.entries()) {
      for (const pi of category.products.keys()) {
        const b64 = demoPhoto(ci + 1, pi + 1);
        expect(b64, `${String(ci + 1)}-${String(pi + 1)}`).not.toBeNull();
        const bytes = Buffer.from(b64 ?? '', 'base64');
        expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');
        expect(bytes.subarray(8, 12).toString('latin1')).toBe('WEBP');
        expect(bytes.length).toBeLessThanOrEqual(60_000);
      }
    }
  });

  it('C29: photos are filled on a starter catalog without them; own photos and goods untouched', async () => {
    const env = await boot(9103);
    try {
      expect((await env.call(env.owner, 'POST', '/settings/demo-catalog')).statusCode).toBe(200);
      const products = (await env.call(env.owner, 'GET', '/products?limit=200')).json<{
        products: { id: string; name: string }[];
      }>().products;
      const patir = products.find((x) => x.name === DEMO_CATALOG[0]?.products[0]?.name);
      const obi = products.find((x) => x.name === DEMO_CATALOG[0]?.products[1]?.name);
      const baton = products.find((x) => x.name === DEMO_CATALOG[0]?.products[2]?.name);
      if (!patir || !obi || !baton) throw new Error('starter goods missing');
      // as on a kassa that loaded the catalog before C29: no photos at all…
      for (const x of products) {
        await env.call(env.owner, 'DELETE', `/products/${x.id}/image`);
      }
      // …except one the owner chose, and one starter good renamed by the owner
      const own = demoPhoto(7, 1) ?? '';
      expect(
        (
          await env.call(env.owner, 'PUT', `/products/${patir.id}/image`, {
            mime: 'image/webp',
            dataBase64: own,
          })
        ).statusCode,
      ).toBe(200);
      const renamed = await env.call(env.owner, 'PATCH', `/products/${baton.id}`, {
        name: 'Baton (bizniki)',
      });
      expect(renamed.statusCode, renamed.body).toBe(200);

      expect((await env.call(env.manager, 'POST', '/settings/demo-photos')).statusCode).toBe(403);
      const r = await env.call(env.owner, 'POST', '/settings/demo-photos');
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({ photos: 98 });

      const data = async (id: string) =>
        (await env.call(env.owner, 'GET', `/products/${id}/image-data`)).json<{
          dataBase64?: string;
        }>().dataBase64;
      expect(await data(patir.id)).toBe(own); // the owner's photo stays
      expect(await data(obi.id)).toBe(demoPhoto(1, 2));
      expect(
        (await env.call(env.owner, 'GET', `/products/${baton.id}/image-data`)).statusCode,
      ).toBe(404);

      // running it again changes nothing
      expect((await env.call(env.owner, 'POST', '/settings/demo-photos')).json()).toEqual({
        photos: 0,
      });
    } finally {
      await env.hub.close();
    }
  });

  it('a manager may not load it', async () => {
    const env = await boot(9102);
    try {
      const r = await env.call(env.manager, 'POST', '/settings/demo-catalog');
      expect(r.statusCode).toBe(403);
    } finally {
      await env.hub.close();
    }
  });
});
