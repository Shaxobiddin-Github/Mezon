import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { provisionAppRole } from '../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from './config.js';
import { buildCloudServer } from './server.js';

const BASE_ENV = {
  DATABASE_URL: 'postgres://mezon_app:secret@localhost:5432/mezon_cloud',
  JWT_SECRET: 'super-secure-jwt-secret-key-at-least-32-chars-long-12345',
  NODE_ENV: 'test',
};

describe('TRUST_PROXY configuration', () => {
  it('trusts nobody by default', () => {
    expect(loadCloudConfig(BASE_ENV).trustProxy).toEqual([]);
    expect(loadCloudConfig({ ...BASE_ENV, TRUST_PROXY: '' }).trustProxy).toEqual([]);
  });

  it('parses a comma separated list of addresses and CIDR ranges', () => {
    const config = loadCloudConfig({
      ...BASE_ENV,
      TRUST_PROXY: '10.0.0.0/8, 172.16.0.0/12,192.168.1.5 , fc00::/7',
    });
    expect(config.trustProxy).toEqual(['10.0.0.0/8', '172.16.0.0/12', '192.168.1.5', 'fc00::/7']);
  });

  it.each(['true', 'caddy', '10.0.0.0/33', '10.0.0.0/8/8', 'fc00::/129', '1'])(
    'rejects %s',
    (value) => {
      expect(() => loadCloudConfig({ ...BASE_ENV, TRUST_PROXY: value })).toThrow(/TRUST_PROXY/);
    },
  );
});

const describePg = shouldRunPgTests() ? describe : describe.skip;

// The login route allows 20 requests a minute for one client address. A request without a body is
// answered 400 after the limiter has counted it, so no account is needed.
const LOGIN_LIMIT = 20;

describePg('@mezon/cloud - real client address behind the reverse proxy', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let behindProxy: FastifyInstance;
  let direct: FastifyInstance;

  const PROXY = '172.18.0.5';

  async function login(
    server: FastifyInstance,
    remoteAddress: string,
    forwardedFor?: string,
  ): Promise<number> {
    const res = await server.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      remoteAddress,
      headers: forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor },
      payload: {},
    });
    return res.statusCode;
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPassword = 'test-cloud-api-app-password-secret-1234';
    process.env.MEZON_APP_DB_PASSWORD = appPassword;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);

    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPassword;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });

    const env = { ...BASE_ENV, DATABASE_URL: appUri.toString() };
    behindProxy = await buildCloudServer({
      config: loadCloudConfig({ ...env, TRUST_PROXY: '172.16.0.0/12' }),
      conn: appConn,
    });
    direct = await buildCloudServer({ config: loadCloudConfig(env), conn: appConn });
    await behindProxy.ready();
    await direct.ready();
  }, 120_000);

  afterAll(async () => {
    if (behindProxy) await behindProxy.close();
    if (direct) await direct.close();
    if (appConn) await appConn.close();
    if (adminConn) await adminConn.close();
    if (container) await container.stop();
  });

  it('counts the rate limit for each client, not for the proxy', async () => {
    for (let i = 0; i < LOGIN_LIMIT; i += 1) {
      expect(await login(behindProxy, PROXY, '203.0.113.10')).toBe(400);
    }
    // The first client has used its minute; the second one, through the same proxy, has not.
    expect(await login(behindProxy, PROXY, '203.0.113.10')).toBe(429);
    expect(await login(behindProxy, PROXY, '198.51.100.20')).toBe(400);
  });

  it('ignores X-Forwarded-For from a peer that is not a trusted proxy', async () => {
    // A client that reaches the API directly cannot get a fresh limit by inventing addresses.
    for (let i = 0; i < LOGIN_LIMIT; i += 1) {
      expect(await login(behindProxy, '203.0.113.99', `192.0.2.${i}`)).toBe(400);
    }
    expect(await login(behindProxy, '203.0.113.99', '192.0.2.200')).toBe(429);
  });

  it('without TRUST_PROXY uses the socket peer and ignores the header', async () => {
    for (let i = 0; i < LOGIN_LIMIT; i += 1) {
      expect(await login(direct, PROXY, `192.0.2.${i}`)).toBe(400);
    }
    expect(await login(direct, PROXY, '192.0.2.200')).toBe(429);
  });
});
