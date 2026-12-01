import type { CloudCabinetStore, CloudDeviceStore, CloudTenantStore } from '@mezon/db-cloud';
import type { IdGenerator, UnixMs, UuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CloudConfig } from './config.js';
import type { CloudLicenceService } from './licence-service.js';
import { PlanLimitError } from './licence-service.js';
import { planLimitReply } from './licence-routes.js';

/**
 * C27 "Kompyutersiz kassa" in the cabinet: the owner sets up the cloud kassa (C26), connects it to
 * this cabinet and gets the phone code, all with clicks. The cloud API talks to the kassa
 * container's control channel on the private Docker network (`CLOUD_KASSA_URL`, shared secret
 * `CLOUD_KASSA_TOKEN`); the kassa belongs to exactly one organization (`CLOUD_KASSA_ORG_ID`).
 *
 * Owner only. The kassa PIN is passed through and never stored or logged here.
 */
export interface CloudKassaRoutesOptions {
  readonly config: CloudConfig;
  readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  readonly cabinetStore: CloudCabinetStore;
  readonly tenantStore: CloudTenantStore;
  readonly deviceStore: CloudDeviceStore;
  readonly licenceService: CloudLicenceService;
  readonly idGen: IdGenerator;
  readonly clock: { nowMs(): UnixMs };
  /** Injected in tests; production uses global fetch. */
  readonly fetchFn?: typeof fetch;
}

const Pin = z.string().regex(/^\d{4,12}$/);
const SetupBody = z.strictObject({ fullName: z.string().trim().min(1).max(120), pin: Pin });
const PinBody = z.strictObject({ pin: Pin });

interface ControlStatus {
  readonly publicOrigin: string;
  readonly needsSetup: boolean;
  readonly cloudPaired: boolean;
}

interface ControlResult {
  readonly status: number;
  readonly body: unknown;
}

/** Hub error code from a relayed control response, e.g. AUTH_INVALID_CREDENTIALS. */
function hubErrorCode(body: unknown): string {
  const err = (body as { error?: { code?: unknown } } | null)?.error;
  return typeof err?.code === 'string' ? err.code : 'KASSA_ERROR';
}

export function isCloudKassaConfigured(config: CloudConfig): boolean {
  return (
    config.cloudKassaUrl !== undefined &&
    config.cloudKassaToken !== undefined &&
    config.cloudKassaOrgId !== undefined
  );
}

export function registerCloudKassaRoutes(app: FastifyInstance, o: CloudKassaRoutesOptions): void {
  const fetchFn = o.fetchFn ?? fetch;
  const { config } = o;

  const control = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<ControlResult> => {
    const res = await fetchFn(`${config.cloudKassaUrl ?? ''}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${config.cloudKassaToken ?? ''}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const json: unknown = await res.json().catch(() => null);
    return { status: res.status, body: json };
  };

  /** Owner of the organization that owns the kassa, or a reply was sent. */
  const ownerGate = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const user = req.user!;
    const actor = await o.cabinetStore.getActor(user.org, user.sub);
    if (actor === null || actor.role !== 'owner') {
      await reply.code(403).send({ error: 'FORBIDDEN', code: 'FORBIDDEN' });
      return false;
    }
    if (!isCloudKassaConfigured(config) || user.org !== config.cloudKassaOrgId) {
      await reply.code(404).send({ error: 'NOT_AVAILABLE', code: 'CLOUD_KASSA_NOT_AVAILABLE' });
      return false;
    }
    return true;
  };

  const unreachable = (reply: FastifyReply) =>
    reply.code(502).send({ error: 'KASSA_UNREACHABLE', code: 'CLOUD_KASSA_UNREACHABLE' });

  const kassaError = (reply: FastifyReply, r: ControlResult) => {
    const code = hubErrorCode(r.body);
    // A refusal (wrong PIN, locked account, already set up) is the user's to fix: 409.
    // Anything else is the kassa's problem: 502.
    const status = r.status >= 400 && r.status < 500 ? 409 : 502;
    return reply.code(status).send({ error: code, code });
  };

  const readStatus = async (): Promise<ControlStatus | null> => {
    try {
      const r = await control('GET', '/control/status');
      return r.status === 200 ? (r.body as ControlStatus) : null;
    } catch {
      return null;
    }
  };

  /**
   * Connects the kassa to this cabinet: a one-time cloud pairing code for the organization's first
   * active store, redeemed by the kassa itself. Skipped when that store already has a kassa
   * (a shop computer): two kassas with separate catalogs must not write into one store.
   */
  const linkCabinet = async (
    org: UuidV7,
    pin: string,
  ): Promise<'linked' | 'store_has_kassa' | 'no_store' | 'no_public_url' | ControlResult> => {
    if (config.publicBaseUrl === undefined) return 'no_public_url';
    const stores = (await o.tenantStore.listStores(org)).filter((s) => s.isActive);
    const store = stores[0];
    if (store === undefined) return 'no_store';
    const devices = await o.cabinetStore.listDevices(org);
    if (devices.some((d) => d.status === 'active' && d.storeName === store.name)) {
      return 'store_has_kassa';
    }
    const nowMs = o.clock.nowMs();
    await o.licenceService.assertCanAdd(org, 'devices', nowMs);
    const code = await o.deviceStore.createPairingCode({
      organizationId: org,
      storeId: store.id,
      deviceName: 'Bulut kassa',
      idGen: o.idGen,
      nowMs,
    });
    const r = await control('POST', '/control/cloud-pair', {
      pin,
      cloudUrl: config.publicBaseUrl,
      code: code.code,
    });
    return r.status === 200 ? 'linked' : r;
  };

  const phoneCode = async (
    reply: FastifyReply,
    pin: string,
    extra: Record<string, unknown>,
  ): Promise<unknown> => {
    const r = await control('POST', '/control/pairing-code', { pin });
    if (r.status !== 201) return kassaError(reply, r);
    const code = r.body as { code: string; expiresAtMs: string };
    const status = await readStatus();
    return reply.code(200).send({
      ...extra,
      code: code.code,
      expiresAtMs: Number(code.expiresAtMs),
      domain: (status?.publicOrigin ?? '').replace(/^https:\/\//, ''),
    });
  };

  app.get('/api/v1/admin/cloud-kassa', { preHandler: [o.requireAdminAuth] }, async (req, reply) => {
    const user = req.user!;
    if (!isCloudKassaConfigured(config) || user.org !== config.cloudKassaOrgId) {
      return reply.code(200).send({ available: false });
    }
    const status = await readStatus();
    if (status === null) return reply.code(200).send({ available: true, reachable: false });
    return reply.code(200).send({
      available: true,
      reachable: true,
      domain: status.publicOrigin.replace(/^https:\/\//, ''),
      needsSetup: status.needsSetup,
      cabinetLinked: status.cloudPaired,
    });
  });

  /** One click: create the owner, connect the kassa to this cabinet, return the phone code. */
  app.post(
    '/api/v1/admin/cloud-kassa/setup',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      if (!(await ownerGate(req, reply))) return reply;
      const body = SetupBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
      try {
        const setup = await control('POST', '/control/setup', body.data);
        if (setup.status !== 201) return kassaError(reply, setup);
        req.log.info({ event: 'cloud_kassa.setup', userId: req.user!.sub }, 'Cloud kassa set up');
        let cabinet: string;
        try {
          const linked = await linkCabinet(req.user!.org, body.data.pin);
          cabinet = typeof linked === 'string' ? linked : hubErrorCode(linked.body);
        } catch (err) {
          cabinet = err instanceof PlanLimitError ? 'plan_limit' : 'failed';
          req.log.warn({ err }, 'Cloud kassa: cabinet link failed');
        }
        return await phoneCode(reply, body.data.pin, { cabinet });
      } catch (err) {
        req.log.warn({ err }, 'Cloud kassa unreachable');
        return unreachable(reply);
      }
    },
  );

  app.post(
    '/api/v1/admin/cloud-kassa/phone-code',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      if (!(await ownerGate(req, reply))) return reply;
      const body = PinBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
      try {
        return await phoneCode(reply, body.data.pin, {});
      } catch {
        return unreachable(reply);
      }
    },
  );

  app.post(
    '/api/v1/admin/cloud-kassa/link-cabinet',
    { preHandler: [o.requireAdminAuth] },
    async (req, reply) => {
      if (!(await ownerGate(req, reply))) return reply;
      const body = PinBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'VALIDATION_ERROR' });
      try {
        const linked = await linkCabinet(req.user!.org, body.data.pin);
        if (typeof linked !== 'string') return kassaError(reply, linked);
        return reply.code(200).send({ cabinet: linked });
      } catch (err) {
        if (err instanceof PlanLimitError) return planLimitReply(reply, err);
        return unreachable(reply);
      }
    },
  );
}
