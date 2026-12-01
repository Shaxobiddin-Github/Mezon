import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PinHasher } from '@mezon/domain';
import { FixedClock, SeededRandomSource } from '@mezon/test-utils';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { assertControlToken, createCloudKassaControl } from './cloud-kassa-control.js';
import { type HubServer, createHubServer } from './index.js';

const HOST = '127.0.0.1:47881';
const TOKEN = 'k'.repeat(40);
const ORIGIN = 'https://kassa1.example.uz';
const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function boot(cloudFetchFn?: typeof fetch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-control-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const hub: HubServer = await createHubServer({
    dbPath: path.join(dir, 'hub.db'),
    port: 47881,
    logLevel: 'silent',
    clock: new FixedClock(BigInt(Date.now())),
    random: new SeededRandomSource(27),
    pinHasher: fastHasher,
    lanPort: 0,
    lanPublicOrigin: ORIGIN,
    ...(cloudFetchFn ? { cloudFetchFn } : {}),
  });
  cleanup.push(() => hub.close());
  const control = createCloudKassaControl(hub, {
    token: TOKEN,
    publicOrigin: ORIGIN,
    hubHost: HOST,
  });
  cleanup.push(() => control.close());
  return { hub, control };
}

const call = (
  control: FastifyInstance,
  method: 'GET' | 'POST',
  url: string,
  payload?: unknown,
  token: string | null = TOKEN,
) =>
  control.inject({
    method,
    url,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

describe('C27 cloud kassa control channel (cabinet → kassa)', () => {
  it('rejects every request without the exact shared token', async () => {
    const { control } = await boot();
    for (const token of [null, '', 'k'.repeat(39), `${TOKEN}x`, 'j'.repeat(40)]) {
      const r = await call(control, 'GET', '/control/status', undefined, token);
      expect(r.statusCode).toBe(401);
    }
    const setup = await call(
      control,
      'POST',
      '/control/setup',
      { fullName: 'X', pin: '849201' },
      null,
    );
    expect(setup.statusCode).toBe(401);
  });

  it('first-run setup, then a phone pairing code with the owner PIN', async () => {
    const { hub, control } = await boot();
    const before = await call(control, 'GET', '/control/status');
    expect(before.json()).toEqual({ publicOrigin: ORIGIN, needsSetup: true, cloudPaired: false });

    // Code before setup: there is no owner to log in as.
    expect(
      (await call(control, 'POST', '/control/pairing-code', { pin: '849201' })).statusCode,
    ).not.toBe(201);

    const setup = await call(control, 'POST', '/control/setup', {
      fullName: 'Ali Valiyev',
      pin: '849201',
    });
    expect(setup.statusCode, setup.body).toBe(201);
    expect(setup.json<{ owner: { username: string } }>().owner.username).toBe('owner');
    expect((await call(control, 'GET', '/control/status')).json()).toMatchObject({
      needsSetup: false,
    });

    // Setup cannot be repeated (nobody can take over an existing kassa through it).
    const again = await call(control, 'POST', '/control/setup', {
      fullName: 'Boshqa',
      pin: '582914',
    });
    expect(again.statusCode).toBe(409);

    const wrong = await call(control, 'POST', '/control/pairing-code', { pin: '000000' });
    expect(wrong.statusCode).toBe(401);

    const ok = await call(control, 'POST', '/control/pairing-code', { pin: '849201' });
    expect(ok.statusCode, ok.body).toBe(201);
    const code = ok.json<{ code: string; fingerprint256: string }>();
    expect(code.code).toMatch(/^[0-9A-Z-]{4,}$/);
    expect(code.fingerprint256).toBe(`origin:${ORIGIN}`);

    // The owner's session used for the code was closed again.
    const sessions = hub.connection.sqlite
      .prepare('SELECT COUNT(*) AS n FROM local_sessions WHERE revoked_at_ms IS NULL')
      .get() as { n: bigint };
    expect(sessions.n).toBe(0n);
  });

  it('validates bodies before touching the hub', async () => {
    const { control } = await boot();
    for (const body of [{}, { fullName: '', pin: '849201' }, { fullName: 'A', pin: '12' }]) {
      expect((await call(control, 'POST', '/control/setup', body)).statusCode).toBe(400);
    }
    const pair = await call(control, 'POST', '/control/cloud-pair', {
      pin: '849201',
      cloudUrl: 'https://guzar.example.uz/evil',
      code: 'ABCDEFGH',
    });
    expect(pair.statusCode).toBe(400);
  });

  it('connects the kassa to the cabinet with a cloud pairing code', async () => {
    const seen: string[] = [];
    const fakeCloud = ((url: string | URL) => {
      seen.push(String(url));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            deviceToken: 'd'.repeat(40),
            deviceRefreshToken: 'drt',
            organizationId: '01900000-0000-7000-8000-000000000001',
            storeId: '01900000-0000-7000-8000-000000000002',
            deviceDbId: '01900000-0000-7000-8000-000000000003',
            organizationName: 'Guzar',
            storeName: "Bosh do'kon",
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    }) as typeof fetch;
    const { control } = await boot(fakeCloud);
    await call(control, 'POST', '/control/setup', { fullName: 'Ali', pin: '849201' });
    const r = await call(control, 'POST', '/control/cloud-pair', {
      pin: '849201',
      cloudUrl: 'https://guzar.example.uz',
      code: 'ABCDEFGH',
    });
    expect(seen[0]).toBe('https://guzar.example.uz/api/v1/devices/pair');
    expect(r.statusCode, r.body).toBe(200);
    expect((await call(control, 'GET', '/control/status')).json()).toMatchObject({
      cloudPaired: true,
    });
  });

  it('token format', () => {
    expect(() => assertControlToken('short')).toThrow(/32/);
    expect(() => assertControlToken(`${'a'.repeat(31)} `)).toThrow();
    expect(assertControlToken(TOKEN)).toBe(TOKEN);
  });
});
