import fs from 'node:fs';
import path from 'node:path';
import { AesGcmSafeStorageAdapter } from './safe-storage-port.js';
import { createHubServer, type HubServer } from './server.js';

/**
 * C26 cloud kassa ("kompyutersiz rejim"): the same hub that runs on the shop's computer, run on a
 * server for one shop. Phones (the Guzar Kassa app) reach its terminal port over the internet
 * through a TLS proxy (Cloudflare Tunnel / Caddy) and pair with a one-time code exactly like on a
 * LAN; the code is bound to the public https origin instead of a self-signed certificate.
 *
 * Settings come only from the environment (never from the repository):
 *   HUB_PUBLIC_ORIGIN  https origin the phones use, e.g. https://non.guzar.uz (required)
 *   HUB_DATA_KEY       base64 of 32 random bytes; encrypts secrets in the database (required)
 *   HUB_DATA_DIR       directory of the database (default /data)
 *   HUB_TERMINAL_PORT  port of the terminal listener (default 47821, all interfaces)
 *   HUB_PORT           loopback port of the hub itself (default 47800; never published)
 */
export interface CloudKassaConfig {
  readonly publicOrigin: string;
  readonly dataKey: Buffer;
  readonly dataDir: string;
  readonly terminalPort: number;
  readonly hubPort: number;
}

const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/;

function port(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65_535) throw new Error(`${name} must be a port`);
  return n;
}

export function loadCloudKassaConfig(env: NodeJS.ProcessEnv): CloudKassaConfig {
  const origin = (env.HUB_PUBLIC_ORIGIN ?? '').trim().toLowerCase().replace(/\/+$/, '');
  if (!ORIGIN_RE.test(origin)) {
    throw new Error('HUB_PUBLIC_ORIGIN must be an https origin without a path');
  }
  const key = Buffer.from((env.HUB_DATA_KEY ?? '').trim(), 'base64');
  if (key.length !== 32) {
    throw new Error('HUB_DATA_KEY must be base64 of exactly 32 random bytes');
  }
  return {
    publicOrigin: origin,
    dataKey: key,
    dataDir: (env.HUB_DATA_DIR ?? '/data').trim() || '/data',
    terminalPort: port(env.HUB_TERMINAL_PORT, 47821, 'HUB_TERMINAL_PORT'),
    hubPort: port(env.HUB_PORT, 47800, 'HUB_PORT'),
  };
}

/** Starts the hub (loopback) and its terminal listener (all interfaces, plain HTTP). */
export async function startCloudKassa(config: CloudKassaConfig): Promise<HubServer> {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const hub = await createHubServer({
    dbPath: path.join(config.dataDir, 'hub.db'),
    host: '127.0.0.1',
    port: config.hubPort,
    allowedOrigins: [],
    lanPort: config.terminalPort,
    lanPublicOrigin: config.publicOrigin,
    safeStorage: new AesGcmSafeStorageAdapter(config.dataKey),
  });
  await hub.listen();
  return hub;
}
