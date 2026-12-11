import { createHash, randomBytes } from 'node:crypto';
import {
  type CloudCreatePairingCodeRequestDto,
  CloudCreatePairingCodeRequestSchema,
  type CloudCreatePairingCodeResponseDto,
  type CloudCreateStoreRequestDto,
  CloudCreateStoreRequestSchema,
  type CloudLoginRequestDto,
  CloudLoginRequestSchema,
  type CloudLoginResponseDto,
  type CloudLogoutRequestDto,
  CloudLogoutRequestSchema,
  type CloudPairDeviceRequestDto,
  CloudPairDeviceRequestSchema,
  type CloudPairDeviceResponseDto,
  type CloudRefreshRequestDto,
  CloudRefreshRequestSchema,
  type CloudRotateDeviceTokenRequestDto,
  CloudRotateDeviceTokenRequestSchema,
  type CloudRotateDeviceTokenResponseDto,
  type CloudStoreDto,
  type CloudUserDto,
  SyncPullQuerySchema,
  parseAndValidateSyncCursors,
  type SyncPullResponseDto,
  type CloudParkedEventDto,
  type CloudParkedListResponseDto,
  CloudResolveParkedRequestSchema,
} from '@mezon/contracts';
import {
  AdminReadStore,
  CloudAddressStore,
  CloudTelegramStore,
  CloudFinanceStore,
  CloudLicenceStore,
  CloudAuthStore,
  CloudBusinessStore,
  CloudDriverStore,
  CloudCabinetStore,
  CloudCatalogControlStore,
  CloudEventStore,
  CloudLegalStore,
  CloudAntifraudStore,
  CloudDeliveryStore,
  CloudDispatchStore,
  CloudLedgerStore,
  CloudPaymentStore,
  CloudSettingsStore,
  CloudTicketStore,
  CloudShopStore,
  CloudBookingStore,
  CloudPermitStore,
  CloudB2bStore,
  AccountDeletionStore,
  IdentityStore,
  CloudEventWriter,
  CloudDeviceStore,
  type CloudParkedEventRecord,
  CloudSyncParkedStore,
  CloudSyncPushStore,
  CloudSyncPullStore,
  ForeignStoreError,
  CloudTenantStore,
  type CloudPgConnection,
  type VerifiedDeviceContext,
  assertNonSuperuserNonBypassRls,
  DriverReviewStore,
  PlatformStore,
  assertPlatformRole,
  createCloudPgPool,
} from '@mezon/db-cloud';
import { createRequireAdminAuth, registerAdminRoutes } from './admin-routes.js';
import { isPlatformEnabled, isTelegramEnabled } from './config.js';
import { OrgStatusGate } from './org-status-gate.js';
import { PlatformJwtService } from './platform/platform-jwt.js';
import { registerPlatformRoutes } from './platform/platform-routes.js';
import { TelegramBotService } from './telegram/bot-service.js';
import { TelegramScheduler } from './telegram/scheduler.js';
import { registerTelegramRoutes } from './telegram-routes.js';
import { CloudLicenceService, PlanLimitError } from './licence-service.js';
import { planLimitReply, registerLicenceRoutes } from './licence-routes.js';
import { PRODUCTION_TRUSTED_LICENCE_KEYS, type TrustedLicenceKey } from '@mezon/licensing';
import { CloudCabinetService } from './cabinet-service.js';
import { registerBusinessRoutes } from './business/business-routes.js';
import { DocumentBox } from './drivers/document-box.js';
import { registerDriverReviewRoutes } from './drivers/driver-review-routes.js';
import { registerDriverRoutes } from './drivers/driver-routes.js';
import { registerCatalogControlRoutes } from './catalog/catalog-control-routes.js';
import { registerMerchantSettingsRoutes } from './settings/merchant-settings-routes.js';
import { registerCabinetRoutes } from './cabinet-routes.js';
import { registerShopRoutes } from './shop-routes.js';
import { registerBookingRoutes } from './booking-routes.js';
import { registerPermitRoutes } from './permit-routes.js';
import { registerB2bRoutes } from './b2b-routes.js';
import { SHOP_SETTINGS } from './shop-settings.js';
import { registerCloudKassaRoutes } from './cloud-kassa-routes.js';
import {
  MIN_CLIENT_VERSION,
  SyncPushRequestSchema,
  type SyncPushRequestDto,
  type SyncPushResponseDto,
} from '@mezon/sync';
import {
  DomainError,
  type IdGenerator,
  MonotonicUuidV7Generator,
  type UnixMs,
  type UuidV7,
  parseUuidV7,
  unixMsFromBigInt,
} from '@mezon/domain';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import * as argon2 from '@node-rs/argon2';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyError,
} from 'fastify';
import { HttpTelegramClient, type TelegramClient } from '@mezon/drivers';
import { registerAddressRoutes } from './addresses/address-routes.js';
import { AddressService } from './addresses/address-service.js';
import type { CloudConfig } from './config.js';
import { type LoginCodeSender, TestLoginCodeSender } from './identity/code-sender.js';
import { MESSAGE_TEMPLATES, MESSAGING_SETTINGS, renderTemplate } from './messaging/templates.js';
import { registerAccountDeletionRoutes } from './identity/account-deletion-routes.js';
import { AccountDeletionJob, AccountDeletionService } from './identity/account-deletion-service.js';
import { registerIdentityRoutes } from './identity/identity-routes.js';
import { IdentityError, IdentityService } from './identity/identity-service.js';
import { DEFAULT_IDENTITY_POLICY, type IdentityPolicy } from './identity/policy.js';
import { AccountTokenService } from './identity/tokens.js';
import { consentMembershipKinds, registerLegalRoutes } from './legal/legal-routes.js';
import { LegalService } from './legal/legal-service.js';
import { registerAntifraudRoutes } from './antifraud/antifraud-routes.js';
import { AntifraudService } from './antifraud/antifraud-service.js';
import { registerDeliveryRoutes } from './delivery/delivery-routes.js';
import { DispatchService } from './delivery/dispatch-service.js';
import { LedgerService } from './delivery/ledger.js';
import { NoCourierService } from './delivery/no-courier.js';
import { createOrderFlow } from './delivery/order-flow.js';
import { registerDeliveryOrderRoutes } from './delivery/order-routes.js';
import { DeliveryOrderService } from './delivery/order-service.js';
import { checkoutLinkFor } from './payments/checkout.js';
import { registerClickRoutes } from './payments/click-routes.js';
import { ClickShopApi } from './payments/click-shop.js';
import { PaymeMerchantApi } from './payments/payme-merchant.js';
import { registerPaymeRoutes } from './payments/payme-routes.js';
import { registerFinanceRoutes } from './finance/finance-routes.js';
import { FinanceService } from './finance/finance.js';
import { EventRecorder, PLATFORM_EVENTS } from './runtime/events.js';
import { registerRuntimeRoutes } from './runtime/runtime-routes.js';
import { createTicketOperatorGuard } from './tickets/operator-guard.js';
import { type TicketRoutesDeps, registerTicketRoutes } from './tickets/ticket-routes.js';
import { TicketService } from './tickets/ticket-service.js';
import { loadTicketPolicy } from './tickets/ticket-settings.js';
import { createSettingsRegistry, loadIdentityPolicy } from './settings/definitions.js';
import { SecretBox } from './settings/secret-box.js';
import { SettingsService } from './settings/settings-service.js';
import { type CloudJwtPayload, CloudJwtService } from './jwt.js';
import { ACCOUNT_LOCK_ATTEMPTS, LoginAttemptGuard, loginAttemptKey } from './login-guard.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: CloudJwtPayload;
    device?: VerifiedDeviceContext;
  }
}

export interface BuildServerOptions {
  readonly config: CloudConfig;
  readonly conn: CloudPgConnection<Record<string, unknown>>;
  readonly jwtService?: CloudJwtService;
  readonly authStore?: CloudAuthStore;
  readonly tenantStore?: CloudTenantStore;
  readonly deviceStore?: CloudDeviceStore;
  readonly syncPushStore?: CloudSyncPushStore;
  readonly adminStore?: AdminReadStore;
  /** T2.8: injected in tests (FakeTelegramClient); production builds HttpTelegramClient. */
  readonly telegramClient?: TelegramClient;
  /** T4.7: licence signing public keys (tests inject a test key; production list is empty until the owner provides one). */
  readonly trustedLicenceKeys?: readonly TrustedLicenceKey[];
  readonly syncPullStore?: CloudSyncPullStore;
  readonly syncParkedStore?: CloudSyncParkedStore;
  readonly idGen?: { nextId(): UuidV7 };
  readonly clock?: { nowMs(): UnixMs };
  /** C27: fetch used to reach the cloud kassa's control channel (tests inject a fake). */
  readonly cloudKassaFetch?: typeof fetch;
  /** Phase 0 unified account: tests inject a sender and tighter limits. */
  readonly loginCodeSender?: LoginCodeSender;
  readonly identityPolicy?: Partial<IdentityPolicy>;
  /** How often the courier search looks for offers that ran out; 0 switches the timer off. */
  readonly dispatchTickMs?: number;
  /** How long resolved settings are cached; tests set 0 to see a change at once. */
  readonly settingsCacheTtlMs?: number;
  /**
   * Platform superadmin panel: a pool connected as `mezon_platform` (tests inject one). Without it
   * the pool is created from PLATFORM_DATABASE_URL; without that the panel's API does not exist.
   */
  readonly platformConn?: CloudPgConnection<Record<string, unknown>>;
}

class OrgBlockedError extends Error {}

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Server errors are logged in full but never sent to the client: Fastify's default handler put the
 * raw message (SQL column names, PG error codes) into the 500 body.
 */
export function cloudErrorHandler(err: FastifyError, req: FastifyRequest, reply: FastifyReply) {
  const statusCode = typeof err.statusCode === 'number' ? err.statusCode : 500;
  if (statusCode >= 500) {
    req.log.error({ err }, 'Unhandled server error');
    return reply.code(500).send({ error: 'Internal Server Error' });
  }
  return reply.code(statusCode).send({ error: err.name, code: err.code, message: err.message });
}

declare module 'fastify' {
  interface FastifyInstance {
    /** T2.8: null when the Telegram bot is not configured; started by `startCloudServer`. */
    telegramScheduler: TelegramScheduler | null;
  }
}

export async function buildCloudServer(options: BuildServerOptions): Promise<FastifyInstance> {
  const { config, conn } = options;

  // S1 requirement: Server startup self-check. Ensures runtime pool connects as non-superuser, non-bypassrls role (mezon_app)
  await assertNonSuperuserNonBypassRls(conn.pool);

  const jwtService = options.jwtService ?? new CloudJwtService(config.jwtSecret);
  const authStore = options.authStore ?? new CloudAuthStore(conn.pool);
  const tenantStore = options.tenantStore ?? new CloudTenantStore(conn.pool);
  const deviceStore = options.deviceStore ?? new CloudDeviceStore(conn.pool);
  const syncPushStore = options.syncPushStore ?? new CloudSyncPushStore(conn.pool);
  const adminStore = options.adminStore ?? new AdminReadStore({ pool: conn.pool });
  const syncPullStore = options.syncPullStore ?? new CloudSyncPullStore(conn.pool);
  const syncParkedStore = options.syncParkedStore ?? new CloudSyncParkedStore(conn.pool);
  const defaultIdGen: IdGenerator = new MonotonicUuidV7Generator({
    clock: { now: () => unixMsFromBigInt(BigInt(Date.now())) },
    random: { nextBytes: (n: number) => randomBytes(n) },
  });
  const idGen = options.idGen ?? defaultIdGen;
  const clock = options.clock ?? { nowMs: () => unixMsFromBigInt(BigInt(Date.now())) };
  const licenceStore = new CloudLicenceStore(conn.pool, idGen);
  const loginGuard = new LoginAttemptGuard();
  const trustedLicenceKeys = options.trustedLicenceKeys ?? PRODUCTION_TRUSTED_LICENCE_KEYS;
  const licenceService = new CloudLicenceService(licenceStore, trustedLicenceKeys);
  const orgGate = new OrgStatusGate(tenantStore);

  const app = Fastify({
    // Real client address behind Caddy: only the listed peers may set X-Forwarded-For. Without it
    // every request has the proxy's address and the rate limits below are shared by everybody.
    trustProxy: config.trustProxy.length > 0 ? config.trustProxy : false,
    logger: {
      level: config.nodeEnv === 'test' ? 'silent' : 'info',
      redact: {
        paths: [
          'req.headers.authorization',
          'body.password',
          'body.refreshToken',
          'password',
          'refreshToken',
          'token',
          'secret',
          'phone',
          'body.phone',
        ],
        censor: '[REDACTED]',
      },
    },
  });

  app.setErrorHandler(cloudErrorHandler);

  // CORS
  await app.register(cors, {
    origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
    credentials: true,
  });

  // Rate Limiting (C5)
  await app.register(rateLimit, {
    max: 1000,
    timeWindow: '1 minute',
  });

  // Auth Hook
  app.decorateRequest('user', undefined);
  app.addHook('preHandler', async (req: FastifyRequest) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      try {
        const payload = await jwtService.verifyAccessToken(token);
        req.user = payload;
      } catch {
        // Leave req.user undefined; individual routes decide if auth is mandatory
      }
    }
  });

  // A blocked organization's cabinet tokens stop working at once (not only when they expire).
  // A superadmin who entered the organization (`imp`) keeps access, to be able to fix things.
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = req.user;
    if (user && user.imp === undefined && !(await orgGate.isActive(user.org))) {
      return reply.code(403).send({
        error: 'Forbidden',
        code: 'ORG_BLOCKED',
        message: 'Organization is blocked',
      });
    }
  });

  function requireAuth(req: FastifyRequest, reply: FastifyReply): CloudJwtPayload {
    if (!req.user) {
      void reply.code(401).send({ error: 'Unauthorized', message: 'Authentication required' });
      throw new Error('AUTH_REQUIRED');
    }
    return req.user;
  }

  // Health checks
  app.get('/health/live', () => ({ status: 'ok' }));

  app.get('/health/ready', async (req, reply) => {
    try {
      await conn.pool.query('SELECT 1');
      return { status: 'ok', database: 'connected' };
    } catch (err) {
      // The database error can name the host and the role: it goes to the log, not to the caller.
      req.log.error({ err }, 'health/ready: database check failed');
      void reply.code(503).send({ status: 'unhealthy' });
    }
  });

  // POST /api/v1/auth/login (C1 Pre-auth & Lockout)
  app.post<{ Body: CloudLoginRequestDto }>(
    '/api/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const parseResult = CloudLoginRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.code(400).send({
          error: 'Validation Error',
          details: parseResult.error.flatten(),
        });
      }

      const { login, password } = parseResult.data;
      const nowMs = clock.nowMs();

      // Pre-auth lookup via SECURITY DEFINER function auth_lookup_login (C1)
      const lookup = await authStore.lookupLogin(login);
      if (!lookup) {
        // Prevent timing enumeration: run dummy hash verify
        await argon2
          .verify(
            '$argon2id$v=19$m=65536,t=3,p=4$dummyhashdummyhashdummyhash$dummyhashdummyhashdummyhash',
            password,
          )
          .catch(() => false);
        return reply.code(401).send({ error: 'Unauthorized', message: 'Invalid credentials' });
      }

      // Check progressive lockout
      // 5 wrong passwords lock this account for this client address only (login-guard.ts); the
      // account-wide lock in the database is the backstop for guessing from many addresses.
      const attemptKey = loginAttemptKey(lookup.userId, req.ip);
      if (
        loginGuard.isBlocked(attemptKey, Number(nowMs)) ||
        (lookup.lockedUntilMs !== null && lookup.lockedUntilMs > BigInt(nowMs))
      ) {
        return reply.code(429).send({
          error: 'Too Many Requests',
          message: 'Account temporarily locked due to failed attempts. Try again later.',
        });
      }

      const isValid = await argon2.verify(lookup.passwordHash, password);
      if (!isValid) {
        const attempts = lookup.failedLoginAttempts + 1;
        const lockedUntilMs =
          attempts >= ACCOUNT_LOCK_ATTEMPTS
            ? unixMsFromBigInt(BigInt(nowMs) + BigInt(FIVE_MINUTES_MS))
            : null;

        await authStore.recordLoginFailure({
          organizationId: lookup.organizationId,
          userId: lookup.userId,
          attempts,
          lockedUntilMs,
          nowMs,
        });

        if (loginGuard.recordFailure(attemptKey, Number(nowMs)) || lockedUntilMs !== null) {
          return reply.code(429).send({
            error: 'Too Many Requests',
            message: 'Account locked for 5 minutes due to 5 failed attempts.',
          });
        }

        return reply.code(401).send({ error: 'Unauthorized', message: 'Invalid credentials' });
      }

      // Only after the password is proven: before it, these answers told anybody whether a login
      // exists, whether it is suspended and what its role is (audit 2026-12, finding 3).
      if (lookup.userStatus !== 'active') {
        return reply.code(403).send({ error: 'Forbidden', message: 'User account is suspended' });
      }

      // Cloud accounts are owners and managers only (T2.1 C3): a cashier row never gets a cloud
      // token (ishchi2 review K3).
      if (lookup.userRole !== 'owner' && lookup.userRole !== 'manager') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only owners and managers have cloud accounts',
        });
      }

      // Successful login -> reset failure counter
      loginGuard.reset(attemptKey);
      if (lookup.failedLoginAttempts > 0 || lookup.lockedUntilMs !== null) {
        await authStore.resetLoginFailure({
          organizationId: lookup.organizationId,
          userId: lookup.userId,
          nowMs,
        });
      }

      // Issue access token (15m)
      const accessToken = await jwtService.signAccessToken({
        sub: lookup.userId,
        org: lookup.organizationId,
        role: lookup.userRole,
        name: lookup.userName,
      });

      // Issue tenant-prefixed refresh token (C2): <organizationId>.<random32bytes>
      const rawSecret = randomBytes(32).toString('base64url');
      const refreshToken = `${lookup.organizationId}.${rawSecret}`;
      const tokenHash = createHash('sha256').update(rawSecret).digest('hex');
      const tokenId = idGen.nextId();
      const expiresAtMs = unixMsFromBigInt(BigInt(nowMs) + BigInt(THIRTY_DAYS_MS));

      await authStore.saveRefreshToken({
        organizationId: lookup.organizationId,
        tokenId,
        userId: lookup.userId,
        tokenHash,
        expiresAtMs,
        nowMs,
      });

      const response: CloudLoginResponseDto = {
        accessToken,
        refreshToken,
        user: {
          id: lookup.userId,
          organizationId: lookup.organizationId,
          username: lookup.userName,
          role: lookup.userRole,
        },
      };

      return reply.code(200).send(response);
    },
  );

  // POST /api/v1/auth/refresh (C2 Tenant-Prefixed Token Rotation & Reuse Detection)
  app.post<{ Body: CloudRefreshRequestDto }>('/api/v1/auth/refresh', async (req, reply) => {
    const parseResult = CloudRefreshRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      return reply.code(400).send({
        error: 'Validation Error',
        details: parseResult.error.flatten(),
      });
    }

    const { refreshToken } = parseResult.data;
    const dotIndex = refreshToken.indexOf('.');
    if (dotIndex === -1) {
      return reply
        .code(401)
        .send({ error: 'Unauthorized', message: 'Invalid refresh token format' });
    }

    const orgIdStr = refreshToken.slice(0, dotIndex);
    const secret = refreshToken.slice(dotIndex + 1);

    let orgId: UuidV7;
    try {
      orgId = parseUuidV7(orgIdStr);
    } catch {
      return reply
        .code(401)
        .send({ error: 'Unauthorized', message: 'Invalid refresh token prefix' });
    }

    const oldHash = createHash('sha256').update(secret).digest('hex');
    const nowMs = clock.nowMs();
    const nextTokenId = idGen.nextId();
    const nextSecret = randomBytes(32).toString('base64url');
    const nextHash = createHash('sha256').update(nextSecret).digest('hex');
    const newExpiresAtMs = unixMsFromBigInt(BigInt(nowMs) + BigInt(THIRTY_DAYS_MS));

    try {
      const rotated = await authStore.rotateRefreshToken({
        organizationId: orgId,
        oldTokenHash: oldHash,
        newTokenId: nextTokenId,
        newTokenHash: nextHash,
        newExpiresAtMs,
        nowMs,
        allowedRoles: ['owner', 'manager'],
      });

      // S1: claims are re-read from the user row on every refresh.
      const newAccessToken = await jwtService.signAccessToken({
        sub: rotated.userId,
        org: orgId,
        role: rotated.role,
        name: rotated.userName,
      });

      const newRefreshToken = `${orgId}.${nextSecret}`;

      return reply.code(200).send({
        accessToken: newAccessToken,
        refreshToken: newRefreshToken,
      });
    } catch (err) {
      if (err instanceof DomainError && err.code === 'AUTH_UNAUTHORIZED') {
        return reply.code(401).send({ error: 'Unauthorized', message: err.message });
      }
      if (err instanceof DomainError && err.code === 'AUTH_FORBIDDEN') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only owners and managers have cloud accounts',
        });
      }
      throw err;
    }
  });

  // POST /api/v1/auth/logout
  app.post<{ Body: CloudLogoutRequestDto }>('/api/v1/auth/logout', async (req, reply) => {
    const parseResult = CloudLogoutRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      return reply
        .code(400)
        .send({ error: 'Validation Error', details: parseResult.error.flatten() });
    }

    const { refreshToken } = parseResult.data;
    const dotIndex = refreshToken.indexOf('.');
    if (dotIndex !== -1) {
      const orgIdStr = refreshToken.slice(0, dotIndex);
      const secret = refreshToken.slice(dotIndex + 1);
      try {
        const orgId = parseUuidV7(orgIdStr);
        const hash = createHash('sha256').update(secret).digest('hex');
        await authStore.revokeRefreshToken({
          organizationId: orgId,
          tokenHash: hash,
          nowMs: clock.nowMs(),
        });
      } catch {
        // Ignore invalid logout tokens gracefully
      }
    }

    return reply.code(200).send({ success: true });
  });

  // GET /api/v1/me
  app.get('/api/v1/me', async (req, reply) => {
    let auth: CloudJwtPayload;
    try {
      auth = requireAuth(req, reply);
    } catch {
      return;
    }

    if (auth.role !== 'owner' && auth.role !== 'manager') {
      return reply.code(403).send({ error: 'Forbidden', message: 'Not a cloud account' });
    }
    const user: CloudUserDto = {
      id: auth.sub,
      organizationId: auth.org,
      username: auth.name,
      role: auth.role,
    };

    return reply.code(200).send({ user });
  });

  // GET /api/v1/stores (Tenant context isolated)
  app.get('/api/v1/stores', async (req, reply) => {
    let auth: CloudJwtPayload;
    try {
      auth = requireAuth(req, reply);
    } catch {
      return;
    }

    const stores = await tenantStore.listStores(auth.org);
    const dtos: CloudStoreDto[] = stores.map((s) => ({
      id: s.id,
      organizationId: s.organizationId,
      name: s.name,
      code: s.code,
      isActive: s.isActive,
      createdAtMs: Number(s.createdAtMs),
      updatedAtMs: Number(s.updatedAtMs),
    }));

    return reply.code(200).send({ stores: dtos });
  });

  // POST /api/v1/stores (Create store under tenant context)
  app.post<{ Body: CloudCreateStoreRequestDto }>('/api/v1/stores', async (req, reply) => {
    let auth: CloudJwtPayload;
    try {
      auth = requireAuth(req, reply);
    } catch {
      return;
    }

    if (auth.role !== 'owner') {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Only tenant owners may create stores',
      });
    }

    const parseResult = CloudCreateStoreRequestSchema.safeParse(req.body);
    if (!parseResult.success) {
      return reply.code(400).send({
        error: 'Validation Error',
        details: parseResult.error.flatten(),
      });
    }

    const { name, code } = parseResult.data;
    const storeId = idGen.nextId();
    const nowMs = clock.nowMs();

    // T4.7: the plan limits growth (never sales). Checked inside the insert transaction.
    let created: Awaited<ReturnType<typeof tenantStore.createStore>>;
    try {
      created = await tenantStore.createStore({
        storeId,
        organizationId: auth.org,
        name,
        code,
        nowMs,
        growthGuard: await licenceService.growthGuard(auth.org, 'stores', nowMs),
      });
    } catch (err) {
      if (err instanceof PlanLimitError) return planLimitReply(reply, err);
      throw err;
    }

    const dto: CloudStoreDto = {
      id: created.id,
      organizationId: created.organizationId,
      name: created.name,
      code: created.code,
      isActive: created.isActive,
      createdAtMs: Number(created.createdAtMs),
      updatedAtMs: Number(created.updatedAtMs),
    };

    return reply.code(201).send({ store: dto });
  });

  async function requireDeviceAuth(
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ readonly device: VerifiedDeviceContext; readonly token: string }> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      void reply.code(401).send({ error: 'Unauthorized', message: 'Device token required' });
      throw new Error('DEVICE_AUTH_REQUIRED');
    }

    const token = authHeader.slice(7).trim();
    try {
      const verified = await deviceStore.verifyDeviceToken(token, clock.nowMs());
      if (!verified) {
        void reply.code(401).send({ error: 'Unauthorized', message: 'Invalid device token' });
        throw new Error('DEVICE_AUTH_REQUIRED');
      }
      if (!(await orgGate.isActive(verified.organizationId))) {
        throw new OrgBlockedError();
      }
      return { device: verified, token };
    } catch (err) {
      if (err instanceof OrgBlockedError) {
        // The till keeps selling offline; only the exchange with the cloud stops until unblocked.
        void reply.code(403).send({
          error: 'Forbidden',
          code: 'ORG_BLOCKED',
          message: 'Organization is blocked',
        });
        throw new Error('ORG_BLOCKED');
      }
      if (err instanceof DomainError) {
        if (err.code === 'DEVICE_TOKEN_REUSE') {
          void reply.code(401).send({
            error: 'Unauthorized',
            code: 'DEVICE_TOKEN_REUSE',
            message: 'Device token reuse detected; device blocked',
          });
          throw new Error('DEVICE_TOKEN_REUSE');
        }
        if (err.code === 'DEVICE_REVOKED' || err.code === 'DEVICE_BLOCKED') {
          void reply.code(403).send({
            error: 'Forbidden',
            code: err.code,
            message: 'Device has been revoked or blocked',
          });
          throw new Error(err.code);
        }
        if (err.code === 'TOKEN_EXPIRED') {
          void reply.code(401).send({
            error: 'Unauthorized',
            code: 'TOKEN_EXPIRED',
            message: 'Device token has expired',
          });
          throw new Error('TOKEN_EXPIRED');
        }
        if (err.code === 'AUTH_UNAUTHORIZED') {
          void reply.code(401).send({
            error: 'Unauthorized',
            code: 'AUTH_UNAUTHORIZED',
            message: err.message,
          });
          throw new Error('AUTH_UNAUTHORIZED');
        }
      }
      void reply.code(401).send({ error: 'Unauthorized', message: 'Device authentication failed' });
      throw new Error('DEVICE_AUTH_REQUIRED');
    }
  }

  // POST /api/v1/devices/pairing-codes (Cabinet owner)
  app.post<{ Body: CloudCreatePairingCodeRequestDto }>(
    '/api/v1/devices/pairing-codes',
    async (req, reply) => {
      let auth: CloudJwtPayload;
      try {
        auth = requireAuth(req, reply);
      } catch {
        return;
      }

      if (auth.role !== 'owner') {
        return reply.code(403).send({
          error: 'Forbidden',
          message: 'Only owner can generate pairing codes',
        });
      }

      const parseResult = CloudCreatePairingCodeRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.code(400).send({
          error: 'Validation Error',
          details: parseResult.error.flatten(),
        });
      }

      const { storeId, name } = parseResult.data;
      const nowMs = clock.nowMs();

      try {
        await licenceService.assertCanAdd(auth.org, 'devices', nowMs);
      } catch (err) {
        if (err instanceof PlanLimitError) return planLimitReply(reply, err);
        throw err;
      }

      try {
        const created = await deviceStore.createPairingCode({
          organizationId: auth.org,
          storeId: parseUuidV7(storeId),
          deviceName: name,
          idGen,
          nowMs,
        });

        const response: CloudCreatePairingCodeResponseDto = {
          code: created.code,
          expiresAtMs: Number(created.expiresAtMs),
          storeId: created.storeId,
          storeName: created.storeName,
        };

        return reply.code(201).send(response);
      } catch (err) {
        if (err instanceof DomainError && err.code === 'STORE_NOT_FOUND') {
          return reply.code(404).send({ error: 'Not Found', message: err.message });
        }
        throw err;
      }
    },
  );

  // POST /api/v1/devices/pair (Pre-auth endpoint, rate-limited: max 20 per minute)
  app.post<{ Body: CloudPairDeviceRequestDto }>(
    '/api/v1/devices/pair',
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const parseResult = CloudPairDeviceRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.code(400).send({
          error: 'Validation Error',
          details: parseResult.error.flatten(),
        });
      }

      const { code, deviceId, platform, appVersion } = parseResult.data;
      const nowMs = clock.nowMs();

      const lookup = await deviceStore.lookupPairingCode(code);
      if (!lookup) {
        return reply.code(404).send({
          error: 'Not Found',
          code: 'PAIRING_CODE_NOT_FOUND',
          message: 'Invalid pairing code',
        });
      }

      if (lookup.usedAtMs !== null) {
        return reply.code(409).send({
          error: 'Conflict',
          code: 'PAIRING_ALREADY_USED',
          message: 'Pairing code has already been used',
        });
      }

      if (lookup.expiresAtMs < BigInt(nowMs)) {
        return reply.code(400).send({
          error: 'Bad Request',
          code: 'PAIRING_CODE_EXPIRED',
          message: 'Pairing code has expired',
        });
      }

      // T4.7: authoritative device limit at pairing time (a code may predate the limit), checked
      // inside the pairing transaction under the organization's growth lock.
      try {
        const paired = await deviceStore.pairDevice({
          pairingLookup: lookup,
          deviceId: parseUuidV7(deviceId),
          platform,
          appVersion,
          idGen,
          nowMs,
          growthGuard: await licenceService.growthGuard(lookup.organizationId, 'devices', nowMs),
        });

        const response: CloudPairDeviceResponseDto = {
          deviceToken: paired.deviceToken,
          organizationId: paired.organizationId,
          storeId: paired.storeId,
          storeName: paired.storeName,
          organizationName: paired.organizationName,
        };

        return reply.code(201).send(response);
      } catch (err) {
        if (err instanceof PlanLimitError) return planLimitReply(reply, err);
        if (err instanceof DomainError) {
          if (err.code === 'PAIRING_ALREADY_USED') {
            return reply.code(409).send({
              error: 'Conflict',
              code: 'PAIRING_ALREADY_USED',
              message: err.message,
            });
          }
          if (err.code === 'DEVICE_ALREADY_REGISTERED') {
            return reply.code(409).send({
              error: 'Conflict',
              code: 'DEVICE_ALREADY_REGISTERED',
              message: err.message,
            });
          }
          if (err.code === 'STORE_NOT_FOUND') {
            return reply.code(404).send({
              error: 'Not Found',
              code: 'STORE_NOT_FOUND',
              message: err.message,
            });
          }
        }
        throw err;
      }
    },
  );

  // POST /api/v1/devices/rotate-token (Authenticated device)
  app.post<{ Body: CloudRotateDeviceTokenRequestDto }>(
    '/api/v1/devices/rotate-token',
    async (req, reply) => {
      let authResult: { device: VerifiedDeviceContext; token: string };
      try {
        authResult = await requireDeviceAuth(req, reply);
      } catch {
        return;
      }

      const parseResult = CloudRotateDeviceTokenRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.code(400).send({
          error: 'Validation Error',
          details: parseResult.error.flatten(),
        });
      }

      const { clientRequestId } = parseResult.data;
      const nowMs = clock.nowMs();

      try {
        const rotated = await deviceStore.rotateDeviceToken({
          currentToken: authResult.token,
          clientRequestId: parseUuidV7(clientRequestId),
          idGen,
          nowMs,
        });

        const response: CloudRotateDeviceTokenResponseDto = {
          deviceToken: rotated.deviceToken,
          expiresAtMs: rotated.expiresAtMs,
        };

        return reply.code(200).send(response);
      } catch (err) {
        if (err instanceof DomainError && err.code === 'DEVICE_TOKEN_REUSE') {
          return reply.code(401).send({
            error: 'Unauthorized',
            code: 'DEVICE_TOKEN_REUSE',
            message: 'Token reuse detected; device blocked',
          });
        }
        throw err;
      }
    },
  );

  // GET /api/v1/devices/me (Authenticated device)
  app.get('/api/v1/devices/me', async (req, reply) => {
    let authResult: { device: VerifiedDeviceContext; token: string };
    try {
      authResult = await requireDeviceAuth(req, reply);
    } catch {
      return;
    }

    return reply.code(200).send({
      deviceId: authResult.device.deviceId,
      organizationId: authResult.device.organizationId,
      storeId: authResult.device.storeId,
      deviceName: authResult.device.deviceName,
      status: authResult.device.status,
    });
  });

  // POST /api/v1/devices/:id/revoke (Cabinet owner)
  app.post<{ Params: { id: string } }>('/api/v1/devices/:id/revoke', async (req, reply) => {
    let auth: CloudJwtPayload;
    try {
      auth = requireAuth(req, reply);
    } catch {
      return;
    }

    if (auth.role !== 'owner') {
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'Only owner can revoke devices',
      });
    }

    let deviceDbId: UuidV7;
    try {
      deviceDbId = parseUuidV7(req.params.id);
    } catch {
      return reply.code(400).send({ error: 'Bad Request', message: 'Invalid device id' });
    }

    const nowMs = clock.nowMs();
    try {
      await deviceStore.revokeDevice({
        organizationId: auth.org,
        deviceDbId,
        nowMs,
      });

      return reply.code(200).send({ success: true, status: 'revoked' });
    } catch (err) {
      if (err instanceof DomainError && err.code === 'DEVICE_NOT_FOUND') {
        return reply.code(404).send({ error: 'Not Found', message: err.message });
      }
      throw err;
    }
  });

  // POST /api/v1/sync/push (Hub outbox sync push engine)
  // C30: a batch holds up to 1 MiB of payloads plus the envelopes; photo batches (C21/C29) reach
  // that, and Fastify's default 1 MiB body limit refused them with 413 forever.
  app.post<{ Body: SyncPushRequestDto }>(
    '/api/v1/sync/push',
    { bodyLimit: 2 * 1024 * 1024 },
    async (req, reply) => {
      let auth: { device: VerifiedDeviceContext; token: string };
      try {
        auth = await requireDeviceAuth(req, reply);
      } catch {
        return;
      }

      const parseResult = SyncPushRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        return reply.code(400).send({
          error: 'Validation Error',
          details: parseResult.error.flatten(),
        });
      }

      const { clientVersion, storeId, deviceId, events } = parseResult.data;

      // Version check: Clients below MIN_CLIENT_VERSION receive 426 Upgrade Required
      if (!isVersionSupported(clientVersion, MIN_CLIENT_VERSION)) {
        return reply.code(426).send({
          error: 'Upgrade Required',
          code: 'CLIENT_VERSION_UNSUPPORTED',
          message: `Client version ${clientVersion} is unsupported; minimum required is ${MIN_CLIENT_VERSION}`,
          minVersion: MIN_CLIENT_VERSION,
        });
      }

      // Verify requesting store and device match token context
      if (storeId !== auth.device.storeId || deviceId !== auth.device.deviceId) {
        return reply.code(403).send({
          error: 'Forbidden',
          code: 'DEVICE_STORE_MISMATCH',
          message: 'Push payload storeId or deviceId does not match authenticated token',
        });
      }

      const nowMs = clock.nowMs();
      const result: SyncPushResponseDto = await syncPushStore.processSyncPushBatch({
        context: auth.device,
        events,
        nowMs,
      });

      return reply.code(200).send(result);
    },
  );

  // Admin Cabinet API routes (T2.7a)
  // T2.8 Telegram bot: enabled only when the token and the webhook secret are configured.
  const telegramStore = new CloudTelegramStore(conn.pool, idGen);
  let telegramBot: TelegramBotService | undefined;
  let telegramScheduler: TelegramScheduler | null = null;
  let telegramClient: TelegramClient | null = null;
  if (isTelegramEnabled(config)) {
    const client =
      options.telegramClient ?? new HttpTelegramClient({ token: config.telegramBotToken ?? '' });
    telegramClient = client;
    telegramBot = new TelegramBotService({
      store: telegramStore,
      client,
      clock,
      digestHour: config.telegramDigestHour,
      publicBaseUrl: config.publicBaseUrl ?? null,
      logger: app.log,
    });
    telegramScheduler = new TelegramScheduler({
      store: telegramStore,
      adminStore,
      client,
      clock,
      digestHour: config.telegramDigestHour,
      reminderHour: config.telegramReminderHour,
      logger: app.log,
    });
    const scheduler = telegramScheduler;
    app.addHook('onClose', () => {
      scheduler.stop();
      return Promise.resolve();
    });
  }
  app.decorate('telegramScheduler', telegramScheduler);
  await registerLicenceRoutes(app, {
    jwtService,
    service: licenceService,
    store: licenceStore,
    clock,
    requireDevice: async (req, reply) => {
      try {
        const r = await requireDeviceAuth(req, reply);
        return { organizationId: r.device.organizationId };
      } catch {
        return null;
      }
    },
  });
  await registerTelegramRoutes(app, {
    config,
    jwtService,
    store: telegramStore,
    bot: telegramBot,
    clock,
  });

  await registerAdminRoutes(app, {
    config,
    conn,
    jwtService,
    authStore,
    adminStore,
    clock,
  });
  // T2.7b: cabinet writes go through the cloud event writer (ordinary sync events).
  const cabinetStore = new CloudCabinetStore(conn.pool);
  const cabinetService = new CloudCabinetService({
    store: cabinetStore,
    writer: new CloudEventWriter(conn.pool, syncPushStore, idGen),
    idGen,
    clock,
  });
  registerCabinetRoutes(app, {
    requireAdminAuth: createRequireAdminAuth(jwtService),
    store: cabinetStore,
    deviceStore,
    clock,
    service: cabinetService,
    allowNegativeStock: (org, storeId) =>
      settings.get(SHOP_SETTINGS.allowNegativeStock, {
        organizationId: org,
        storeId,
        regionId: null,
      }),
  });
  // Phase 0 settings mechanism: every undecided number is a key with a default, overridable
  // per platform, region or organization, with author and effective date.
  const settings = new SettingsService({
    store: new CloudSettingsStore(conn.pool, () => idGen.nextId()),
    registry: createSettingsRegistry(),
    clock,
    secretBox: config.settingsSecretKey ? new SecretBox(config.settingsSecretKey) : null,
    cacheTtlMs: options.settingsCacheTtlMs,
  });
  // Legal documents and the consent registry; asks nobody anything until it is switched on.
  // Made here because both the platform panel and the unified account use it.
  const legal = new LegalService({
    store: new CloudLegalStore(conn.pool, () => idGen.nextId()),
    settings,
    clock,
  });
  // Measurement events (active shop, sign-ins, ...). Recording never fails a request.
  const events = new EventRecorder({
    store: new CloudEventStore(conn.pool, () => idGen.nextId()),
    settings,
    clock,
    onError: (err, name) => app.log.warn({ err, event: name }, 'measurement event was not written'),
  });
  // Driver document files are encrypted with a key of their own, derived from the same
  // environment value as provider credentials. Without it uploads are refused.
  const driverDocumentBox = config.settingsSecretKey
    ? new DocumentBox(config.settingsSecretKey)
    : null;
  // What a client asks before sign-in: app version check and module switches.
  registerRuntimeRoutes(app, { settings, clock });
  // Delivery price: one server-side answer for every client (off until the module is switched on).
  registerDeliveryRoutes(app, { settings, clock });
  const paymentStore = new CloudPaymentStore(conn.pool, () => idGen.nextId());
  registerClickRoutes(app, { click: new ClickShopApi({ store: paymentStore, settings, clock }) });
  // Payme calls each merchant's own address; silent until the merchant switches Payme on.
  registerPaymeRoutes(app, {
    payme: new PaymeMerchantApi({
      store: paymentStore,
      settings,
      clock,
    }),
  });
  // Delivery orders, the merchant's side. A placed order and each move start or end the courier
  // search and write the cash journal. Everything refuses until the delivery module is on.
  const businessStore = new CloudBusinessStore(conn.pool, () => idGen.nextId());
  const deliveryStore = new CloudDeliveryStore(conn.pool, () => idGen.nextId());
  const dispatchStore = new CloudDispatchStore(conn.pool, () => idGen.nextId());
  const ledgerStore = new CloudLedgerStore(conn.pool, () => idGen.nextId());
  const dispatch = new DispatchService({
    store: dispatchStore,
    orders: deliveryStore,
    settings,
    clock,
  });
  // Anti-fraud: flags and a journal row, never a block. Silent until switched on in settings.
  const antifraud = new AntifraudService({
    store: new CloudAntifraudStore(conn.pool, () => idGen.nextId()),
    settings,
    clock,
    onFlag: (order, finding) =>
      app.log.warn(
        { event: 'antifraud.flag', orderId: order.id, rule: finding.rule },
        'an order tripped an anti-fraud rule',
      ),
  });
  registerAntifraudRoutes(app, { requireAdminAuth: createRequireAdminAuth(jwtService), antifraud });
  const deliveryOrders = new DeliveryOrderService({
    store: deliveryStore,
    settings,
    clock,
    isPaid: (organizationId, orderId) => paymentStore.isOrderPaid(organizationId, orderId),
    onMoved: createOrderFlow({
      dispatch,
      settings,
      antifraud,
      ledger: new LedgerService({ store: ledgerStore, settings, clock }),
      onError: (err, step, order) =>
        app.log.error(
          { err, step, orderId: order.id, status: order.status },
          'a step after a delivery order move failed',
        ),
    }),
  });
  const noCourier = new NoCourierService({
    dispatches: dispatchStore,
    orders: deliveryOrders,
    ledger: ledgerStore,
    settings,
    clock,
  });
  registerDeliveryOrderRoutes(app, {
    requireAdminAuth: createRequireAdminAuth(jwtService),
    branches: businessStore,
    orders: deliveryOrders,
    payments: {
      link: (order) => checkoutLinkFor(settings, order),
      isPaid: (organizationId, orderId) => paymentStore.isOrderPaid(organizationId, orderId),
    },
  });
  // Delivery runs on a clock: an unanswered offer passes to the next courier.
  const dispatchTickMs = options.dispatchTickMs ?? 5_000;
  if (dispatchTickMs > 0) {
    let ticking = false;
    const timer = setInterval(() => {
      if (ticking) return;
      ticking = true;
      // An order nobody accepted in time is cancelled by the same clock.
      // So is an order nobody took within the limit.
      Promise.all([dispatch.tick(), deliveryOrders.cancelUnaccepted(), noCourier.cancelUnserved()])
        .catch((err: unknown) => app.log.error({ err }, 'delivery clock tick failed'))
        .finally(() => {
          ticking = false;
        });
    }, dispatchTickMs);
    timer.unref();
    app.addHook('onClose', () => {
      clearInterval(timer);
    });
  }
  // The merchant's own settings (payment methods, fulfilment, ...), per organization or branch.
  registerMerchantSettingsRoutes(app, {
    settings,
    business: new CloudBusinessStore(conn.pool, () => idGen.nextId()),
    requireAdminAuth: createRequireAdminAuth(jwtService),
  });
  // Phase 0 business core: business type, branch profile and working hours (cabinet side).
  registerBusinessRoutes(app, {
    store: businessStore,
    requireAdminAuth: createRequireAdminAuth(jwtService),
    clock,
    settings,
    onEvent: (e) => {
      const at = { organizationId: e.organizationId };
      if (e.name === 'merchant.profile_saved') {
        void events.record(
          PLATFORM_EVENTS.merchantProfileSaved,
          { businessTypeKey: e.businessTypeKey, isNew: e.isNew },
          at,
        );
      } else if (e.name === 'branch.profile_saved') {
        void events.record(PLATFORM_EVENTS.branchProfileSaved, {}, at);
      } else {
        void events.record(PLATFORM_EVENTS.branchHoursSaved, {}, at);
      }
    },
  });
  // Catalog control (12.5): forbidden category, missing photo or price, fiscal code format.
  registerCatalogControlRoutes(app, {
    store: new CloudCatalogControlStore(conn.pool),
    settings,
    requireAdminAuth: createRequireAdminAuth(jwtService),
  });
  // C27: "Kompyutersiz kassa" set up from the cabinet (owner only).
  registerCloudKassaRoutes(app, {
    config,
    requireAdminAuth: createRequireAdminAuth(jwtService),
    cabinetStore,
    tenantStore,
    deviceStore,
    licenceService,
    idGen,
    clock,
    ...(options.cloudKassaFetch ? { fetchFn: options.cloudKassaFetch } : {}),
  });
  // Operators of the ticket desk are platform staff; without the panel there is no operator side.
  let ticketOperator: TicketRoutesDeps['operator'];
  // Platform superadmin panel: its own database role and pool, its own token secret and audience.
  if (isPlatformEnabled(config) && config.platformJwtSecret !== undefined) {
    const platformConn =
      options.platformConn ??
      createCloudPgPool({ connectionString: config.platformDatabaseUrl, max: 5 });
    if (options.platformConn === undefined) {
      app.addHook('onClose', async () => {
        await platformConn.close();
      });
    }
    let platformReady = false;
    try {
      await assertPlatformRole(platformConn.pool);
      platformReady = true;
    } catch (err) {
      // A misconfigured panel must never stop the tills from syncing: the API starts without it.
      app.log.error({ err }, 'Platform panel is OFF: its database connection failed the check');
    }
    if (platformReady) {
      const platformLicenceStore = new CloudLicenceStore(platformConn.pool, idGen);
      const platformJwt = new PlatformJwtService(config.platformJwtSecret);
      const platformStore = new PlatformStore(platformConn.pool, idGen);
      ticketOperator = createTicketOperatorGuard({
        platformJwt,
        store: platformStore,
        allowedIps: config.platformAllowedIps,
        clock,
      });
      registerPlatformRoutes(app, {
        config,
        platformSecret: config.platformJwtSecret,
        platformJwt,
        store: platformStore,
        tenantStore: new CloudTenantStore(platformConn.pool),
        licenceStore: platformLicenceStore,
        licenceService: new CloudLicenceService(platformLicenceStore, trustedLicenceKeys),
        trustedLicenceKeys,
        cabinetJwt: jwtService,
        idGen,
        clock,
        businessTypes: new CloudBusinessStore(platformConn.pool, () => idGen.nextId()),
        onOrganizationStatusChanged: (organizationId) => orgGate.invalidate(organizationId),
        legal,
        settings,
        // Money reports and the risk fund (specification 14.1, 14.2); off until switched on.
        extend: (ctx) =>
          registerFinanceRoutes(
            app,
            ctx,
            new FinanceService({
              store: new CloudFinanceStore(platformConn.pool, () => idGen.nextId()),
              settings,
              clock,
            }),
          ),
      });
      // Phase 1: platform staff approve, return or block drivers (issue #87).
      registerDriverReviewRoutes(app, {
        store: new DriverReviewStore(platformConn.pool),
        platformStore,
        platformJwt,
        platformAllowedIps: config.platformAllowedIps,
        settings,
        documentBox: driverDocumentBox,
        idGen,
        clock,
        onEvent: (e) =>
          void events.record(
            PLATFORM_EVENTS.driverApplicationDecided,
            { decision: e.decision },
            { accountId: e.accountId, regionId: e.regionId },
          ),
      });
    }
  }
  // V2 / F5: online shop window (public) and its cabinet side.
  const shopStore = new CloudShopStore(conn.pool, () => idGen.nextId());
  const booking = registerBookingRoutes(app, {
    store: new CloudBookingStore(conn.pool, () => idGen.nextId()),
    shops: shopStore,
    telegramStore,
    telegramClient,
    requireAdminAuth: createRequireAdminAuth(jwtService),
    clock,
    settings,
  });
  const permitStore = new CloudPermitStore(conn.pool, () => idGen.nextId());
  registerPermitRoutes(app, {
    store: permitStore,
    shops: shopStore,
    business: businessStore,
    settings,
    requireAdminAuth: createRequireAdminAuth(jwtService),
    clock,
  });
  const b2bStore = new CloudB2bStore(conn.pool, () => idGen.nextId());
  registerB2bRoutes(app, {
    store: b2bStore,
    shops: shopStore,
    requireAdminAuth: createRequireAdminAuth(jwtService),
    clock,
  });
  registerShopRoutes(app, {
    store: shopStore,
    b2b: b2bStore,
    permits: permitStore,
    bookingAvailable: booking.bookingAvailable,
    telegramStore,
    telegramClient,
    requireAdminAuth: createRequireAdminAuth(jwtService),
    clock,
    settings,
    business: new CloudBusinessStore(conn.pool, () => idGen.nextId()),
    orderStock: (p) => cabinetService.syncShopOrderStock(p),
    requireDevice: async (req, reply) => {
      try {
        return (await requireDeviceAuth(req, reply)).device;
      } catch (err) {
        if (reply.sent) return null;
        throw err;
      }
    },
  });
  // Phase 0: unified account (phone + one-time code). Absent until a code channel is configured.
  let identityService: IdentityService | undefined;
  if (config.identityCodeChannel !== 'off' || options.loginCodeSender) {
    const httpPolicy = { ...DEFAULT_IDENTITY_POLICY, ...options.identityPolicy };
    const identity = new IdentityService({
      store: new IdentityStore(conn.pool),
      tokens: new AccountTokenService(config.jwtSecret),
      sender: options.loginCodeSender ?? new TestLoginCodeSender(),
      // The numbers come from the settings mechanism; what a caller pinned down wins.
      policy: () => loadIdentityPolicy(settings, options.identityPolicy),
      loginCodeText: async ({ code, ttlSec, locale }) =>
        renderTemplate(settings, MESSAGE_TEMPLATES.loginCode, locale, {
          code,
          ttl_min: Math.max(1, Math.round(ttlSec / 60)),
          sender: await settings.get(MESSAGING_SETTINGS.senderName),
        }),
      onEvent: (e) => {
        if (e.name === 'login_code.requested') {
          void events.record(PLATFORM_EVENTS.loginCodeRequested, { channel: e.channel });
        } else {
          void events.record(
            e.name === 'account.created'
              ? PLATFORM_EVENTS.accountCreated
              : PLATFORM_EVENTS.accountSignedIn,
            { platform: e.platform },
            { accountId: e.accountId, source: e.platform },
          );
        }
      },
      // Consent must never stand between a person and signing in: a failure here is logged
      // and the client simply learns nothing about consents from this answer.
      legalAtSignIn: async (input) => {
        try {
          if (!(await legal.isEnabled())) return null;
          await legal.accept({
            account: input.account,
            versionIds: input.acceptedVersionIds,
            strict: false,
            evidence: {
              context: 'sign_in',
              locale: input.account.locale,
              platform: input.platform,
              sessionId: input.sessionId,
              ip: input.ip,
              userAgent: input.userAgent,
            },
          });
          const status = await legal.status({
            account: input.account,
            membershipKinds: consentMembershipKinds(input),
          });
          return { consentRequired: status.consentRequired };
        } catch (err) {
          app.log.warn({ err }, 'legal consent hook failed at sign-in');
          return null;
        }
      },
      idGen,
      clock,
    });
    identityService = identity;
    registerIdentityRoutes(app, { policy: httpPolicy, service: identity });
    // 12.15: delete my account, give me my data. Modules that keep personal data (addresses,
    // orders) join by adding an AccountDataParticipant here.
    const accountDeletion = new AccountDeletionService({
      store: new AccountDeletionStore(conn.pool),
      settings,
      participants: [],
      idGen,
      clock,
      onEvent: (e) =>
        void events.record(
          PLATFORM_EVENTS.accountDeletion,
          { step: e.name },
          { accountId: e.accountId },
        ),
      onError: (err, accountId) =>
        app.log.error({ err, accountId }, 'account deletion failed; it is retried at the next run'),
    });
    registerAccountDeletionRoutes(app, { identity, service: accountDeletion });
    const accountDeletionJob = new AccountDeletionJob(accountDeletion, (err) =>
      app.log.error({ err }, 'account deletion run failed'),
    );
    accountDeletionJob.start();
    app.addHook('onClose', () => {
      accountDeletionJob.stop();
    });
    registerLegalRoutes(app, {
      service: legal,
      authenticate: (token) => identity.authenticate(token),
      clock,
    });
    // Phase 1: a person applies to become a driver (issue #87). Closed until
    // `drivers.registration.enabled` is switched on for a region.
    registerDriverRoutes(app, {
      store: new CloudDriverStore(conn.pool),
      settings,
      authenticate: (token) => identity.authenticate(token),
      documentBox: driverDocumentBox,
      idGen,
      clock,
      onEvent: (e) => {
        if (e.name === 'driver.application_submitted') {
          void events.record(
            PLATFORM_EVENTS.driverApplicationSubmitted,
            { transport: e.transport },
            { accountId: e.accountId, regionId: e.regionId },
          );
        }
      },
    });
    // Specification 15.2: saved addresses, address search and the landmark list. Each part
    // answers 404 until its setting is switched on.
    registerAddressRoutes(app, {
      authenticate: (token) => identity.authenticate(token),
      service: new AddressService({
        store: new CloudAddressStore(conn.pool, () => idGen.nextId()),
        settings,
        clock,
        onGeocoderError: (err, provider) =>
          app.log.warn({ err, provider }, 'geocoder did not answer'),
      }),
    });
  }
  // Complaints and requests (specification 11.4). Registered always; every route answers
  // 404 TICKETS_OFF until `support.tickets.enabled` is switched on.
  registerTicketRoutes(app, {
    service: new TicketService({
      store: new CloudTicketStore(conn.pool, () => idGen.nextId()),
      policy: () => loadTicketPolicy(settings),
      clock,
    }),
    clock,
    resolveAccount: async (req) => {
      const header = req.headers.authorization;
      if (!identityService || !header?.startsWith('Bearer ')) return null;
      try {
        const who = await identityService.authenticate(header.slice(7).trim());
        return {
          accountId: who.account.id,
          name: who.account.displayName,
          memberships: who.memberships,
        };
      } catch (err) {
        if (err instanceof IdentityError) return null;
        throw err;
      }
    },
    ...(ticketOperator ? { operator: ticketOperator } : {}),
  });
  // T2.6: parked push events of the calling hub's store (device token). View, retry, acknowledge.
  const toParkedDto = (r: CloudParkedEventRecord): CloudParkedEventDto => ({
    id: parseUuidV7(r.id),
    eventId: parseUuidV7(r.eventId),
    entity: r.entity,
    entityId: parseUuidV7(r.entityId),
    missingRefEntity: r.missingRefEntity,
    missingRefId: r.missingRefId,
    attempts: r.attempts,
    status: r.status,
    resolution: r.resolution,
    resolvedByUserId: r.resolvedByUserId === null ? null : parseUuidV7(r.resolvedByUserId),
    resolvedAtMs: r.resolvedAtMs,
    resolutionNote: r.resolutionNote,
    createdAtMs: r.createdAtMs,
  });

  app.get('/api/v1/sync/parked', async (req, reply) => {
    let authResult: { device: VerifiedDeviceContext; token: string };
    try {
      authResult = await requireDeviceAuth(req, reply);
    } catch {
      return;
    }
    const rows = await syncParkedStore.listForDevice(authResult.device);
    const body: CloudParkedListResponseDto = { parked: rows.map(toParkedDto) };
    return reply.code(200).send(body);
  });

  app.post<{ Params: { id: string } }>('/api/v1/sync/parked/:id/resolve', async (req, reply) => {
    let authResult: { device: VerifiedDeviceContext; token: string };
    try {
      authResult = await requireDeviceAuth(req, reply);
    } catch {
      return;
    }
    const parsed = CloudResolveParkedRequestSchema.safeParse(req.body);
    let id: UuidV7;
    try {
      id = parseUuidV7(req.params.id);
    } catch {
      return reply.code(400).send({ error: 'Validation Error', message: 'Invalid id' });
    }
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Validation Error', details: parsed.error.flatten() });
    }
    try {
      const row = await syncParkedStore.resolve({
        device: authResult.device,
        id,
        action: parsed.data.action,
        userId: parseUuidV7(parsed.data.userId),
        note: parsed.data.note && parsed.data.note.length > 0 ? parsed.data.note : null,
        nowMs: clock.nowMs(),
      });
      req.log.info(
        {
          event: 'sync.parked_resolved',
          parkedId: row.id,
          action: parsed.data.action,
          deviceId: authResult.device.deviceId,
          userId: parsed.data.userId,
        },
        'Cloud parked event resolved',
      );
      return reply.code(200).send({ parked: toParkedDto(row) });
    } catch (err) {
      if (err instanceof DomainError && err.code === 'SYNC_CONFLICT_NOT_FOUND') {
        return reply.code(404).send({ error: 'Not Found', code: err.code, message: err.message });
      }
      if (err instanceof DomainError && err.code === 'SYNC_CONFLICT_ALREADY_RESOLVED') {
        return reply.code(409).send({ error: 'Conflict', code: err.code, message: err.message });
      }
      if (err instanceof DomainError && err.code === 'AUTH_FORBIDDEN') {
        return reply.code(403).send({ error: 'Forbidden', code: err.code, message: err.message });
      }
      throw err;
    }
  });

  // GET /api/v1/sync/pull (Hub sync pull engine - T2.4)
  app.get<{ Querystring: { cursors?: string; limit?: string } }>(
    '/api/v1/sync/pull',
    async (req, reply) => {
      let auth: { device: VerifiedDeviceContext; token: string };
      try {
        auth = await requireDeviceAuth(req, reply);
      } catch {
        return;
      }

      const parseQuery = SyncPullQuerySchema.safeParse(req.query);
      if (!parseQuery.success) {
        return reply.code(400).send({
          error: 'Bad Request',
          code: 'INVALID_QUERY',
          message: parseQuery.error.message,
        });
      }

      const { cursors: cursorsStr, limit } = parseQuery.data;
      const parsedCursors = parseAndValidateSyncCursors(cursorsStr);
      if (!parsedCursors.success) {
        return reply.code(400).send({
          error: 'Bad Request',
          code: 'INVALID_CURSORS',
          message: parsedCursors.error,
        });
      }

      try {
        const pullResult: SyncPullResponseDto = await syncPullStore.getSyncPullEvents({
          context: auth.device,
          cursors: parsedCursors.cursors,
          limit,
        });
        return reply.code(200).send(pullResult);
      } catch (err: unknown) {
        if (err instanceof ForeignStoreError) {
          return reply.code(400).send({
            error: 'Bad Request',
            code: 'FOREIGN_STORE_ID',
            message: err instanceof Error ? err.message : String(err),
          });
        }
        throw err;
      }
    },
  );

  return app;
}

function isVersionSupported(clientVersion: string, minVersion: string): boolean {
  const [cMaj = 0, cMin = 0, cPatch = 0] = clientVersion.split('.').map(Number);
  const [mMaj = 0, mMin = 0, mPatch = 0] = minVersion.split('.').map(Number);
  if (cMaj !== mMaj) return cMaj > mMaj;
  if (cMin !== mMin) return cMin > mMin;
  return cPatch >= mPatch;
}
