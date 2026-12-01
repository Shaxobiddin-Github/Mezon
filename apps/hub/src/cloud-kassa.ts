import fs from 'node:fs';
import path from 'node:path';
import { assertControlToken, createCloudKassaControl } from './cloud-kassa-control.js';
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
 *   HUB_CONTROL_TOKEN  C27: shared secret for the web cabinet's control channel (optional; without
 *                      it there is no control channel and setup stays a server command)
 *   HUB_CONTROL_PORT   port of that channel on the private network (default 47822, never public)
 */
export interface CloudKassaConfig {
  readonly publicOrigin: string;
  readonly dataKey: Buffer;
  readonly dataDir: string;
  readonly terminalPort: number;
  readonly hubPort: number;
  readonly controlToken: string | null;
  readonly controlPort: number;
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
    controlToken:
      (env.HUB_CONTROL_TOKEN ?? '').trim() === ''
        ? null
        : assertControlToken(env.HUB_CONTROL_TOKEN),
    controlPort: port(env.HUB_CONTROL_PORT, 47822, 'HUB_CONTROL_PORT'),
  };
}

export interface CloudKassa {
  readonly hub: HubServer;
  /** True when the cabinet control channel is listening. */
  readonly controlEnabled: boolean;
  close(): Promise<void>;
}

/**
 * Starts the hub (loopback), its terminal listener (all interfaces, plain HTTP) and, when a token
 * is configured, the cabinet control channel.
 */
export async function startCloudKassa(config: CloudKassaConfig): Promise<CloudKassa> {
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
  if (config.controlToken === null) {
    return { hub, controlEnabled: false, close: () => hub.close() };
  }
  const control = createCloudKassaControl(hub, {
    token: config.controlToken,
    publicOrigin: config.publicOrigin,
    hubHost: `127.0.0.1:${String(config.hubPort)}`,
  });
  try {
    await control.listen({ host: '0.0.0.0', port: config.controlPort });
  } catch (err) {
    await hub.close();
    throw err;
  }
  return {
    hub,
    controlEnabled: true,
    async close() {
      try {
        await control.close();
      } finally {
        await hub.close();
      }
    },
  };
}
