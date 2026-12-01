import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoginResponseSchema } from '@mezon/contracts';
import type { PinHasher } from '@mezon/domain';
import { lanPairingProof } from '@mezon/drivers/node';
import { FixedClock, SeededRandomSource } from '@mezon/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { loadCloudKassaConfig } from './cloud-kassa.js';
import { type CreateHubServerOptions, type HubServer, createHubServer } from './index.js';

const HOST = '127.0.0.1:47879';
const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};
const dirs: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  for (const h of hubs.splice(0)) await h.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const nonce = () => randomBytes(18).toString('base64url');

async function boot(seed: number, extra: Partial<CreateHubServerOptions> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-cloudkassa-'));
  dirs.push(dir);
  const clock = new FixedClock(BigInt(Date.now()));
  const hub = await createHubServer({
    dbPath: path.join(dir, 'hub.db'),
    port: 47879,
    logLevel: 'silent',
    clock,
    random: new SeededRandomSource(seed),
    pinHasher: fastHasher,
    ...extra,
  });
  hubs.push(hub);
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
    payload: { fullName: 'Kassir', username: 'kassa', role: 'cashier', pin: '582914' },
  });
  const cashier = await login('kassa', '582914');
  const lan = await hub.listenLan({ host: '127.0.0.1', port: 0 });
  const target = { host: '127.0.0.1', port: lan.port };
  const newCode = async () => {
    const r = await hub.app.inject({
      method: 'POST',
      url: '/lan/pairing-codes',
      headers: h(owner),
    });
    expect(r.statusCode, r.body).toBe(201);
    return r.json<{ code: string; fingerprint256: string }>();
  };
  return { hub, dir, clock, h, owner, cashier, lan, target, newCode };
}

const ORIGIN = 'https://non.guzar.test';

async function http(
  port: number,
  method: 'GET' | 'POST',
  pathname: string,
  opts: { body?: unknown; key?: string; token?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.key !== undefined) headers['x-mezon-terminal'] = opts.key;
  if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
  const res = await fetch(`http://127.0.0.1:${String(port)}${pathname}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('C26 cloud kassa: phones pair over the internet, bound to the public origin', () => {
  it('pairs with a code bound to the origin; a proof for another origin is refused', async () => {
    const env = await boot(4601, { lanPublicOrigin: ORIGIN });
    const hello = await http(env.lan.port, 'GET', '/lan/hello');
    expect(hello.json.fingerprint256).toBe(`origin:${ORIGIN}`);
    const { code, fingerprint256 } = await env.newCode();
    expect(fingerprint256).toBe(`origin:${ORIGIN}`);

    // a proxy on another domain (or a phishing copy) cannot use the code
    const n1 = nonce();
    const mitm = await http(env.lan.port, 'POST', '/lan/pair', {
      body: {
        terminalName: 'Telefon',
        nonce: n1,
        proof: lanPairingProof(code, 'terminal', 'origin:https://evil.test', n1),
      },
    });
    expect(mitm.status).toBe(401);
    expect((mitm.json.error as { code: string }).code).toBe('LAN_PAIRING_REJECTED');

    const n2 = nonce();
    const paired = await http(env.lan.port, 'POST', '/lan/pair', {
      body: {
        terminalName: 'Telefon',
        nonce: n2,
        proof: lanPairingProof(code, 'terminal', `origin:${ORIGIN}`, n2),
      },
    });
    expect(paired.status, JSON.stringify(paired.json)).toBe(200);
    expect(paired.json.hubProof).toBe(lanPairingProof(code, 'hub', `origin:${ORIGIN}`, n2));
    const key = `${String(paired.json.terminalId)}.${String(paired.json.terminalKey)}`;

    // without the key nothing passes; with it the phone logs in and works
    expect((await http(env.lan.port, 'GET', '/shifts/current')).status).toBe(401);
    const login = await http(env.lan.port, 'POST', '/auth/login', {
      key,
      body: { username: 'kassa', pin: '582914' },
    });
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    const shift = await http(env.lan.port, 'GET', '/shifts/current', {
      key,
      token: String(login.json.token),
    });
    expect(shift.status, JSON.stringify(shift.json)).toBe(200);
  });
});

describe('C26 cloud kassa config', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  it('needs an https origin and a 32-byte data key', () => {
    expect(loadCloudKassaConfig({ HUB_PUBLIC_ORIGIN: ORIGIN, HUB_DATA_KEY: key })).toMatchObject({
      publicOrigin: ORIGIN,
      dataDir: '/data',
      terminalPort: 47821,
      hubPort: 47800,
      controlToken: null,
      controlPort: 47822,
    });
    // C27: the cabinet control channel only with a strong token.
    const env = { HUB_PUBLIC_ORIGIN: ORIGIN, HUB_DATA_KEY: key };
    expect(loadCloudKassaConfig({ ...env, HUB_CONTROL_TOKEN: 'z'.repeat(40) }).controlToken).toBe(
      'z'.repeat(40),
    );
    expect(() => loadCloudKassaConfig({ ...env, HUB_CONTROL_TOKEN: 'short' })).toThrow(/32/);
    expect(() =>
      loadCloudKassaConfig({ HUB_PUBLIC_ORIGIN: 'http://x.uz', HUB_DATA_KEY: key }),
    ).toThrow(/https/);
    expect(() =>
      loadCloudKassaConfig({ HUB_PUBLIC_ORIGIN: `${ORIGIN}/kassa`, HUB_DATA_KEY: key }),
    ).toThrow(/https/);
    expect(() =>
      loadCloudKassaConfig({ HUB_PUBLIC_ORIGIN: ORIGIN, HUB_DATA_KEY: 'c2hvcnQ=' }),
    ).toThrow(/32/);
  });
});
