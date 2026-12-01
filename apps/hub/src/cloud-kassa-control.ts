import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { z } from 'zod';
import type { HubServer } from './server.js';

/**
 * C27 cloud kassa control channel: lets the owner's web cabinet (the cloud API, on the same
 * private Docker network) do the first-run setup, connect the kassa to the cabinet and get a phone
 * pairing code, so nobody has to type server commands.
 *
 * - Listens on HUB_CONTROL_PORT inside the private network only; it is never given a public
 *   hostname (the tunnel routes the kassa domain to the terminal port).
 * - Every request needs `Authorization: Bearer <HUB_CONTROL_TOKEN>` (a shared secret, at least 32
 *   characters, compared in constant time).
 * - Everything except the first-run setup also needs the owner's PIN, and goes through the hub's
 *   own routes (login lockout, permissions and audit stay exactly as on a shop computer).
 */
export interface CloudKassaControlOptions {
  readonly token: string;
  readonly publicOrigin: string;
  /** Host header the loopback hub accepts, e.g. `127.0.0.1:47800`. */
  readonly hubHost: string;
}

const OWNER_USERNAME = 'owner';
const Pin = z.string().regex(/^\d{4,12}$/);
const SetupBody = z.strictObject({ fullName: z.string().trim().min(1).max(120), pin: Pin });
const PinBody = z.strictObject({ pin: Pin });
const CloudPairBody = z.strictObject({
  pin: Pin,
  cloudUrl: z.string().regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/),
  code: z.string().regex(/^[2-9A-HJ-NP-Z]{8}$/),
});

export function assertControlToken(raw: string | undefined): string {
  const token = (raw ?? '').trim();
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
    throw new Error('HUB_CONTROL_TOKEN must be 32-256 characters [A-Za-z0-9_-]');
  }
  return token;
}

function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createCloudKassaControl(
  hub: Pick<HubServer, 'app'>,
  options: CloudKassaControlOptions,
): FastifyInstance {
  const token = assertControlToken(options.token);
  const app = Fastify({ logger: false, bodyLimit: 4096 });

  app.addHook('onRequest', async (req, reply) => {
    const auth = req.headers.authorization ?? '';
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!sameSecret(given, token)) {
      await reply.code(401).send({ error: { code: 'CONTROL_UNAUTHORIZED' } });
    }
  });

  const hubCall = async (
    method: 'GET' | 'POST',
    url: string,
    payload?: unknown,
    bearer?: string,
  ): Promise<{ status: number; body: unknown }> => {
    const res = await hub.app.inject({
      method,
      url,
      headers: {
        host: options.hubHost,
        ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
      },
      ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
    });
    let body: unknown = null;
    try {
      body = res.json();
    } catch {
      body = null;
    }
    return { status: res.statusCode, body };
  };

  const relay = (reply: FastifyReply, r: { status: number; body: unknown }) =>
    reply.code(r.status).send(r.body);

  /** Logs the owner in with the PIN, runs `fn`, and always logs out again. */
  const asOwner = async (
    reply: FastifyReply,
    pin: string,
    fn: (bearer: string) => Promise<{ status: number; body: unknown }>,
  ) => {
    const login = await hubCall('POST', '/auth/login', { username: OWNER_USERNAME, pin });
    if (login.status !== 200) return relay(reply, login);
    const bearer = (login.body as { token: string }).token;
    try {
      return relay(reply, await fn(bearer));
    } finally {
      await hubCall('POST', '/auth/logout', undefined, bearer);
    }
  };

  const bad = (reply: FastifyReply) =>
    reply.code(400).send({ error: { code: 'VALIDATION_ERROR' } });

  app.get('/control/status', async (_req, reply) => {
    const health = await hubCall('GET', '/health');
    const cloud = await hubCall('GET', '/cloud/status');
    const needsSetup = (health.body as { needsSetup?: boolean } | null)?.needsSetup === true;
    const cloudStatus = (cloud.body as { status?: string } | null)?.status ?? 'unpaired';
    return reply.code(200).send({
      publicOrigin: options.publicOrigin,
      needsSetup,
      cloudPaired: cloudStatus !== 'unpaired',
    });
  });

  app.post('/control/setup', async (req, reply) => {
    const body = SetupBody.safeParse(req.body);
    if (!body.success) return bad(reply);
    return relay(
      reply,
      await hubCall('POST', '/setup', {
        owner: { fullName: body.data.fullName, username: OWNER_USERNAME, pin: body.data.pin },
      }),
    );
  });

  app.post('/control/cloud-pair', async (req, reply) => {
    const body = CloudPairBody.safeParse(req.body);
    if (!body.success) return bad(reply);
    return asOwner(reply, body.data.pin, (bearer) =>
      hubCall(
        'POST',
        '/cloud/pair',
        { cloudUrl: body.data.cloudUrl, code: body.data.code },
        bearer,
      ),
    );
  });

  app.post('/control/pairing-code', async (req, reply) => {
    const body = PinBody.safeParse(req.body);
    if (!body.success) return bad(reply);
    return asOwner(reply, body.data.pin, (bearer) =>
      hubCall('POST', '/lan/pairing-codes', {}, bearer),
    );
  });

  return app;
}
