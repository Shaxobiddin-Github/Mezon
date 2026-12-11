import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  type CloudBusinessStore,
  type CloudLicenceStore,
  type CloudTenantStore,
  type LegalVersionRow,
  type PlatformAdminRole,
  type PlatformAuditOutcome,
  type PlatformDatabaseHealth,
  type PlatformStore,
  type SettingScope,
  type SettingScopeKind,
} from '@mezon/db-cloud';
import {
  type UnixMs,
  type UuidV7,
  normalizeCloudLogin,
  parseUuidV7,
  unixMsFromBigInt,
} from '@mezon/domain';
import { PLAN_CATALOG, type TrustedLicenceKey, verifyLicence } from '@mezon/licensing';
import * as argon2 from '@node-rs/argon2';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CloudConfig } from '../config.js';
import type { CloudJwtService } from '../jwt.js';
import { type CloudLicenceService, nodeEd25519LicenceVerifier } from '../licence-service.js';
import { SaveBusinessTypeRequestSchema } from '@mezon/contracts';
import { toBusinessTypeDto } from '../business/business-routes.js';
import { MODULE_CATALOG } from '../business/module-catalog.js';
import { SettingsError, type SettingsService } from '../settings/settings-service.js';
import { type LegalDraftInput, LegalError, type LegalService } from '../legal/legal-service.js';
import type { SettingDefinition } from '../settings/registry.js';
import type { PlatformJwtPayload, PlatformJwtService } from './platform-jwt.js';
import { STAFF_WORK_SETTINGS } from './staff-settings.js';
import { buildStaffWork, shiftView } from './staff-work.js';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  totpProvisioningUri,
  verifyTotpCode,
} from './totp.js';

declare module 'fastify' {
  interface FastifyRequest {
    platformAdmin?: PlatformJwtPayload & { readonly role: PlatformAdminRole };
    /** Until when this session counts as freshly confirmed by an authenticator code. */
    platformConfirmedUntilMs?: bigint | null;
  }
}

export interface PlatformRoutesOptions {
  readonly config: CloudConfig;
  /** Legal documents and their versions; without it the panel has no such screen. */
  readonly legal?: LegalService;
  /** PLATFORM_JWT_SECRET (also the key material that protects the TOTP secrets). */
  readonly platformSecret: string;
  readonly platformJwt: PlatformJwtService;
  readonly store: PlatformStore;
  /** Tenant store bound to the PLATFORM pool (creates organizations). */
  readonly tenantStore: CloudTenantStore;
  /** Licence store and service bound to the PLATFORM pool. */
  readonly licenceStore: CloudLicenceStore;
  readonly licenceService: CloudLicenceService;
  readonly trustedLicenceKeys: readonly TrustedLicenceKey[];
  /** The cabinet's JWT service: signs the short token a superadmin enters an organization with. */
  readonly cabinetJwt: CloudJwtService;
  readonly idGen: { nextId(): UuidV7 };
  readonly clock: { nowMs(): UnixMs };
  /** The settings mechanism; without it the panel has no settings screen. */
  readonly settings?: SettingsService;
  /** Called after an organization's status changed, so the API stops trusting a cached status. */
  readonly onOrganizationStatusChanged?: (organizationId: UuidV7) => void;
  /** Stage 10: business types bound to the PLATFORM pool (it may write them). */
  readonly businessTypes?: CloudBusinessStore;
  /** Other panel modules add their routes here, behind the same session and audit journal. */
  readonly extend?: (ctx: PlatformRouteContext) => void;
}

type PlatformPreHandler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** What a panel module needs to add routes of its own. */
export interface PlatformRouteContext {
  /** A live panel session. */
  readonly guarded: { readonly preHandler: PlatformPreHandler[] };
  /** A live panel session and a code typed within the last few minutes. */
  readonly confirmed: { readonly preHandler: PlatformPreHandler[] };
  readonly actorOf: (req: FastifyRequest) => { readonly id: UuidV7; readonly login: string };
  readonly audit: (
    req: FastifyRequest,
    actor: { readonly id: UuidV7 | null; readonly login: string },
    action: string,
    outcome: PlatformAuditOutcome,
    target?: {
      readonly orgId?: string | null;
      readonly type?: string | null;
      readonly id?: string | null;
    },
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) => Promise<void>;
}

const SaveBusinessTypeBody = SaveBusinessTypeRequestSchema.extend({
  reason: z.string().trim().min(3).max(300),
});

const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
/**
 * Idle limit: the access token lives 10 minutes, so a panel in use refreshes at least that often.
 * No refresh for 30 minutes means nobody was working, and the session is closed.
 */
const SESSION_IDLE_MS = 30 * 60 * 1000;
/**
 * Dangerous actions (blocking, entering an organization, licences and money, passwords) need a
 * code typed within the last 5 minutes; signing in counts as the first confirmation.
 */
const CONFIRM_WINDOW_MS = 5 * 60 * 1000;
/** Home screen windows: a register is "silent" after a day, a licence "ends soon" in two weeks. */
const ATTENTION_SILENT_MS = 24 * 60 * 60 * 1000;
const ATTENTION_LICENCE_MS = 14 * 24 * 60 * 60 * 1000;
const ATTENTION_NEW_MS = 7 * 24 * 60 * 60 * 1000;
const ATTENTION_FAILED_MS = 24 * 60 * 60 * 1000;
const LOCK_AFTER_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;
/** Lifetime of the cabinet token a superadmin enters an organization with (not refreshable). */
export const PLATFORM_ENTER_TOKEN_TTL = '30m';
const REFRESH_COOKIE_NAME = 'mezon_platform_refresh';
const REFRESH_COOKIE_PATH = '/api/v1/platform/auth';
const DUMMY_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$dummyhashdummyhashdummyhash$dummyhashdummyhashdummyhash';

const LoginBody = z.strictObject({
  login: z.string().trim().min(3).max(200),
  password: z.string().min(1).max(400),
  /**
   * Left out on the first step of the shared sign-in page: a correct password then gets
   * `TOTP_REQUIRED` and the page asks for the code. A session is never issued without the code.
   */
  code: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
});

const ConfirmBody = z.strictObject({ code: z.string().regex(/^\d{6}$/) });

const CreateOrganizationBody = z.strictObject({
  name: z.string().trim().min(2).max(120),
  storeName: z.string().trim().min(1).max(120),
  storeCode: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
  ownerName: z.string().trim().min(2).max(80),
  ownerLogin: z.string().trim().min(3).max(200),
});

const ReasonBody = z.strictObject({ reason: z.string().trim().min(3).max(300) });
const LegalDraftBody = z.strictObject({
  /** Checked in full by the legal service; here only that it is an object. */
  document: z.record(z.string(), z.unknown()),
  reason: z.string().trim().min(3).max(300),
});
const LegalPublishBody = z.strictObject({
  kind: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  /** When the version comes into force; now when left out. */
  effectiveFromMs: z.number().int().positive().optional(),
  /** Skips the notice period; the reason says why. */
  urgent: z.boolean().optional(),
  reason: z.string().trim().min(3).max(300),
});
/** A support contact written down by an operator: who asked, and what was said or done. */
const SupportNoteBody = z.strictObject({
  text: z.string().trim().min(3).max(1000),
  contact: z.string().trim().max(100).optional(),
});
const SETTING_KEY = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,5}$/);
const ScopeBody = z
  .strictObject({
    kind: z.enum(['platform', 'region', 'organization']),
    id: z.string().uuid().nullable(),
  })
  .optional();
const SettingsQuery = z.strictObject({
  regionId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
});
const SettingHistoryQuery = z.strictObject({
  key: SETTING_KEY,
  scopeKind: z.enum(['platform', 'region', 'organization']).default('platform'),
  scopeId: z.string().uuid().optional(),
});
const SettingBody = z.strictObject({
  key: SETTING_KEY,
  /** Where the value applies; the whole platform when left out. */
  scope: ScopeBody,
  /** `null` removes the platform-wide override: the default is in force again. */
  value: z.unknown(),
  reason: z.string().trim().min(3).max(300),
  /** Skips the key's notice period; the reason is the note that says why. */
  urgent: z.boolean().optional(),
});
const SecretBody = z.strictObject({
  key: SETTING_KEY,
  scope: ScopeBody,
  value: z.string().min(1).max(8192).nullable(),
  reason: z.string().trim().min(3).max(300),
});
const DAY_MS = 86_400_000;
/** The database answering a trivial query slower than this is worth an operator's eye. */
const HEALTH_DB_SLOW_MS = 500;
/** Above this share of the database's connections the next burst may be refused. */
const HEALTH_DB_CONNECTIONS_SHARE = 0.8;
/** A process younger than this was restarted (a deploy, or a crash) a moment ago. */
const HEALTH_RECENT_RESTART_SEC = 600;
/** The work report never covers more than a quarter at once. */
const STAFF_WORK_MAX_RANGE_MS = 92 * DAY_MS;
const StaffWorkQuery = z.strictObject({
  fromMs: z.coerce.number().int().min(0).optional(),
  toMs: z.coerce.number().int().min(0).optional(),
});
const BreakBody = z.strictObject({ on: z.boolean() });
/** A shift in use is touched at most this often, however many requests the screen makes. */
const SHIFT_TOUCH_GAP_MS = 30_000;
/** How long the shift rules read from the settings are reused before they are read again. */
const SHIFT_RULES_TTL_MS = 60_000;
const StaffRole = z.enum(['superadmin', 'support', 'viewer']);
const RoleBody = z.strictObject({ role: StaffRole, reason: z.string().trim().min(3).max(300) });

/**
 * What each role may call. Reading is open to every signed-in staff member; a change needs the
 * support desk's role when it is everyday support work, and the superadmin's for everything else.
 * A route that is not listed here is superadmin-only, so a new route is closed by default.
 */
const ROLE_RANK: Readonly<Record<PlatformAdminRole, number>> = {
  viewer: 0,
  support: 1,
  superadmin: 2,
};
const SUPPORT_ROUTES: ReadonlySet<string> = new Set([
  '/api/v1/platform/auth/confirm',
  '/api/v1/platform/organizations/:id/notes',
  '/api/v1/platform/organizations/:id/users/:userId/block',
  '/api/v1/platform/organizations/:id/users/:userId/unblock',
  '/api/v1/platform/organizations/:id/users/:userId/reset-password',
  '/api/v1/platform/organizations/:id/users/:userId/sessions/revoke',
  '/api/v1/platform/organizations/:id/devices/:deviceId/block',
  '/api/v1/platform/organizations/:id/devices/:deviceId/unblock',
]);
/** One's own shift: every staff member keeps it, whatever the role. */
const OWN_ROUTES: ReadonlySet<string> = new Set([
  '/api/v1/platform/shift/start',
  '/api/v1/platform/shift/break',
  '/api/v1/platform/shift/end',
]);
export function requiredPlatformRole(method: string, routeUrl: string): PlatformAdminRole {
  if (method === 'GET' || method === 'HEAD' || OWN_ROUTES.has(routeUrl)) return 'viewer';
  return SUPPORT_ROUTES.has(routeUrl) ? 'support' : 'superadmin';
}

const STAFF_LOGIN = /^[a-z0-9][a-z0-9._@+-]{2,99}$/;
const CreateStaffBody = z.strictObject({
  login: z
    .string()
    .trim()
    .transform((v) => v.toLowerCase())
    .pipe(z.string().regex(STAFF_LOGIN)),
  name: z.string().trim().min(1).max(100),
  role: StaffRole.default('viewer'),
  reason: z.string().trim().min(3).max(300),
});
const InvoiceBody = z.strictObject({ period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/) });
const LicenceBody = z.strictObject({ envelope: z.unknown() });

const ListQuery = z.object({
  search: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const AuditQuery = z.object({
  organizationId: z.string().uuid().optional(),
  action: z.string().trim().min(1).max(80).optional(),
  beforeMs: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** A region's names by language, from its `name_json`; empty when that is not an object of texts. */
function regionNames(raw: string): Record<string, string> {
  const parsed = parseJson(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq !== -1 && trimmed.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(trimmed.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** `::ffff:1.2.3.4` (IPv4 seen through an IPv6 socket) is compared as `1.2.3.4`. */
export function normalizeIp(ip: string): string {
  const lower = ip.trim().toLowerCase();
  return lower.startsWith('::ffff:') && lower.includes('.') ? lower.slice(7) : lower;
}

const ms = (v: bigint | null): number | null => (v === null ? null : Number(v));

/**
 * Platform superadmin API (`/api/v1/platform/*`). Everything here is cross-organization, so every
 * route except sign-in requires a live platform session, and every change is written to the
 * append-only platform audit journal.
 */
export function registerPlatformRoutes(app: FastifyInstance, o: PlatformRoutesOptions): void {
  const { config, store, clock } = o;
  const isProd = config.nodeEnv === 'production';

  const clientIp = (req: FastifyRequest): string => normalizeIp(req.ip);
  const userAgent = (req: FastifyRequest): string => {
    const ua = req.headers['user-agent'];
    return typeof ua === 'string' ? ua : '';
  };

  const ipAllowed = (req: FastifyRequest): boolean =>
    config.platformAllowedIps.length === 0 ||
    config.platformAllowedIps.map(normalizeIp).includes(clientIp(req));

  const setRefreshCookie = (reply: FastifyReply, value: string, maxAgeSeconds: number) => {
    void reply.header(
      'Set-Cookie',
      `${REFRESH_COOKIE_NAME}=${encodeURIComponent(value)}; Path=${REFRESH_COOKIE_PATH}; HttpOnly; SameSite=Strict; Max-Age=${String(maxAgeSeconds)}${isProd ? '; Secure' : ''}`,
    );
  };
  const clearRefreshCookie = (reply: FastifyReply) => setRefreshCookie(reply, '', 0);

  /** CSRF guard of the cookie routes: a header a cross-site form cannot set, plus the Origin list. */
  const rejectCsrf = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (req.headers['x-mezon-platform'] !== '1') {
      void reply
        .code(400)
        .send({ error: 'Bad Request', message: 'Missing X-Mezon-Platform header' });
      return true;
    }
    const origin = req.headers.origin;
    if (origin && !config.corsOrigins.includes('*') && !config.corsOrigins.includes(origin)) {
      void reply.code(403).send({ error: 'Forbidden', message: 'Cross-origin request rejected' });
      return true;
    }
    return false;
  };

  const audit = async (
    req: FastifyRequest,
    actor: { readonly id: UuidV7 | null; readonly login: string },
    action: string,
    outcome: PlatformAuditOutcome,
    target: {
      readonly orgId?: string | null;
      readonly type?: string | null;
      readonly id?: string | null;
    } = {},
    details: Readonly<Record<string, string | number | boolean | null>> = {},
  ): Promise<void> => {
    await store.appendAudit({
      adminId: actor.id,
      adminLogin: actor.login,
      action,
      outcome,
      targetOrgId: target.orgId ?? null,
      targetType: target.type ?? null,
      targetId: target.id ?? null,
      ip: clientIp(req),
      userAgent: userAgent(req),
      details,
      nowMs: clock.nowMs(),
    });
  };

  /** Shift rules from the settings, reused for a minute; the defaults when there are no settings. */
  let shiftRulesCache: {
    readonly atMs: number;
    readonly idleMs: number;
    readonly longShiftMs: number;
  } | null = null;
  const shiftRules = async () => {
    const atMs = Number(clock.nowMs());
    if (shiftRulesCache && atMs - shiftRulesCache.atMs < SHIFT_RULES_TTL_MS) return shiftRulesCache;
    const read = <T>(definition: { readonly defaultValue: T }, value: T | undefined) =>
      value ?? definition.defaultValue;
    const [idleMinutes, longHours] = o.settings
      ? await Promise.all([
          o.settings.get(STAFF_WORK_SETTINGS.idleMinutes),
          o.settings.get(STAFF_WORK_SETTINGS.longShiftHours),
        ])
      : [undefined, undefined];
    shiftRulesCache = {
      atMs,
      idleMs: read(STAFF_WORK_SETTINGS.idleMinutes, idleMinutes) * 60_000,
      longShiftMs: read(STAFF_WORK_SETTINGS.longShiftHours, longHours) * 3_600_000,
    };
    return shiftRulesCache;
  };

  /**
   * Bearer platform token + a live session + an active admin, re-checked in the database on every
   * request: signing out, disabling an admin or replacing credentials takes effect immediately.
   */
  const requirePlatformAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!ipAllowed(req)) {
      return reply.code(403).send({ error: 'Forbidden', code: 'PLATFORM_IP_DENIED' });
    }
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'Unauthorized', message: 'Missing Bearer token' });
    }
    let payload: PlatformJwtPayload;
    try {
      payload = await o.platformJwt.verifyAccessToken(header.slice(7).trim());
    } catch {
      return reply.code(401).send({ error: 'Unauthorized', message: 'Invalid or expired token' });
    }
    const nowMs = clock.nowMs();
    const [session, admin] = await Promise.all([
      store.getSession(payload.sid),
      store.getAdminById(payload.sub),
    ]);
    if (
      !session ||
      session.adminId !== payload.sub ||
      session.revokedAtMs !== null ||
      session.expiresAtMs <= BigInt(nowMs) ||
      !admin ||
      admin.status !== 'active'
    ) {
      return reply.code(401).send({ error: 'Unauthorized', message: 'Session is not active' });
    }
    req.platformAdmin = {
      ...payload,
      login: admin.login,
      name: admin.displayName,
      role: admin.role,
    };
    req.platformConfirmedUntilMs = session.confirmedUntilMs;
    const need = requiredPlatformRole(req.method, req.routeOptions.url ?? '');
    if (ROLE_RANK[admin.role] < ROLE_RANK[need]) {
      await audit(
        req,
        { id: admin.id, login: admin.login },
        'auth.role_denied',
        'denied',
        {},
        { route: `${req.method} ${req.routeOptions.url ?? ''}`, role: admin.role },
      );
      return reply.code(403).send({ error: 'Forbidden', code: 'ROLE_FORBIDDEN' });
    }
    // A request is a sign of work: the open shift notes it. Never worth failing the request for.
    void shiftRules()
      .then((rules) =>
        store.touchShift({
          adminId: admin.id,
          nowMs,
          idleMs: rules.idleMs,
          minGapMs: SHIFT_TOUCH_GAP_MS,
        }),
      )
      .catch((err: unknown) => req.log.warn({ err }, 'platform shift: activity not recorded'));
  };

  /** After `requirePlatformAuth`: refuses unless a code was typed within the last few minutes. */
  const requireFreshCode = async (req: FastifyRequest, reply: FastifyReply) => {
    const until = req.platformConfirmedUntilMs ?? null;
    if (until === null || until <= BigInt(clock.nowMs())) {
      return reply
        .code(403)
        .send({ error: 'Forbidden', code: 'CONFIRM_REQUIRED', message: 'Code required' });
    }
  };

  const guarded = { preHandler: [requirePlatformAuth] };
  const confirmed = { preHandler: [requirePlatformAuth, requireFreshCode] };
  const actorOf = (req: FastifyRequest) => {
    const a = req.platformAdmin!;
    return { id: a.sub, login: a.login };
  };
  const uuid = (raw: string): UuidV7 | null => {
    try {
      return parseUuidV7(raw);
    } catch {
      return null;
    }
  };
  const badRequest = (reply: FastifyReply) =>
    reply.code(400).send({ error: 'Validation Error', code: 'VALIDATION_ERROR' });
  const notFound = (reply: FastifyReply) =>
    reply.code(404).send({ error: 'Not Found', code: 'NOT_FOUND' });

  // ------------------------------------------------------------------ sign-in

  app.post(
    '/api/v1/platform/auth/login',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (!ipAllowed(req)) {
        return reply.code(403).send({ error: 'Forbidden', code: 'PLATFORM_IP_DENIED' });
      }
      const body = LoginBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const login = body.data.login.toLowerCase();
      const nowMs = clock.nowMs();
      // One answer for a wrong login, a wrong password and a wrong code.
      const denied = () =>
        reply.code(401).send({ error: 'Unauthorized', message: 'Invalid credentials' });

      const admin = await store.findAdminByLogin(login);
      if (!admin) {
        await argon2.verify(DUMMY_HASH, body.data.password).catch(() => false);
        // The shared sign-in page tries every wrong cabinet password here without a code: journal
        // only attempts that carry a code, or the journal fills with other people's typos.
        if (body.data.code !== undefined) {
          await audit(
            req,
            { id: null, login },
            'auth.login',
            'denied',
            {},
            { reason: 'unknown_login' },
          );
        }
        return denied();
      }
      const actor = { id: admin.id, login: admin.login };
      if (admin.status !== 'active') {
        await audit(req, actor, 'auth.login', 'denied', {}, { reason: 'disabled' });
        return denied();
      }
      if (admin.lockedUntilMs !== null && admin.lockedUntilMs > BigInt(nowMs)) {
        await audit(req, actor, 'auth.login', 'denied', {}, { reason: 'locked' });
        return reply.code(429).send({
          error: 'Too Many Requests',
          message: 'Account temporarily locked due to failed attempts. Try again later.',
        });
      }

      const fail = async (reason: string) => {
        const attempts = admin.failedLoginAttempts + 1;
        await store.recordAdminLoginFailure({
          adminId: admin.id,
          attempts,
          lockedUntilMs:
            attempts >= LOCK_AFTER_ATTEMPTS
              ? unixMsFromBigInt(BigInt(nowMs) + BigInt(LOCK_MS))
              : null,
          nowMs,
        });
        await audit(req, actor, 'auth.login', 'denied', {}, { reason, attempts });
        return denied();
      };

      const passwordOk = await argon2.verify(admin.passwordHash, body.data.password);
      if (!passwordOk) return fail('bad_password');
      const code = body.data.code;
      if (code === undefined) {
        // Not a failure and not a sign-in: the lock still counts wrong passwords before this point.
        await audit(req, actor, 'auth.login', 'denied', {}, { reason: 'code_required' });
        return reply
          .code(401)
          .send({ error: 'Unauthorized', code: 'TOTP_REQUIRED', message: 'Code required' });
      }

      let step: bigint | null;
      try {
        step = verifyTotpCode(
          decryptTotpSecret(admin.totpSecretEnc, o.platformSecret),
          code,
          nowMs,
        );
      } catch {
        // The stored secret cannot be decrypted (PLATFORM_JWT_SECRET changed): nobody can sign in
        // until `superadmin reset` issues new credentials. Never fall back to password only.
        await audit(req, actor, 'auth.login', 'error', {}, { reason: 'totp_secret_unreadable' });
        return denied();
      }
      if (step === null) return fail('bad_code');
      // A code is accepted once: this also refuses a replay of a code captured a moment ago.
      const accepted = await store.acceptTotpStepAndRecordLogin(admin.id, step, nowMs);
      if (!accepted) return fail('code_reused');

      const secret = randomBytes(32).toString('base64url');
      const sessionId = await store.createSession({
        adminId: admin.id,
        tokenHash: sha256Hex(secret),
        expiresAtMs: unixMsFromBigInt(BigInt(nowMs) + BigInt(SESSION_LIFETIME_MS)),
        ip: clientIp(req),
        userAgent: userAgent(req),
        confirmedUntilMs: unixMsFromBigInt(BigInt(nowMs) + BigInt(CONFIRM_WINDOW_MS)),
        nowMs,
      });
      const accessToken = await o.platformJwt.signAccessToken({
        sub: admin.id,
        sid: sessionId,
        login: admin.login,
        name: admin.displayName,
      });
      setRefreshCookie(reply, `${sessionId}.${secret}`, SESSION_LIFETIME_MS / 1000);
      await audit(req, actor, 'auth.login', 'ok', {}, { sessionId });
      return reply.code(200).send({
        accessToken,
        admin: { id: admin.id, login: admin.login, name: admin.displayName, role: admin.role },
      });
    },
  );

  app.post(
    '/api/v1/platform/auth/refresh',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (rejectCsrf(req, reply)) return reply;
      if (!ipAllowed(req)) {
        return reply.code(403).send({ error: 'Forbidden', code: 'PLATFORM_IP_DENIED' });
      }
      const unauthorized = () => {
        clearRefreshCookie(reply);
        return reply.code(401).send({ error: 'Unauthorized', message: 'Session is not active' });
      };
      const cookie = parseCookie(req.headers.cookie, REFRESH_COOKIE_NAME);
      const dot = cookie?.indexOf('.') ?? -1;
      if (!cookie || dot === -1) return unauthorized();
      const sessionId = uuid(cookie.slice(0, dot));
      if (sessionId === null) return unauthorized();

      const nowMs = clock.nowMs();
      const nextSecret = randomBytes(32).toString('base64url');
      const session = await store.rotateSession({
        sessionId,
        oldTokenHash: sha256Hex(cookie.slice(dot + 1)),
        newTokenHash: sha256Hex(nextSecret),
        nowMs,
        idleLimitMs: SESSION_IDLE_MS,
      });
      if (!session) return unauthorized();
      const admin = await store.getAdminById(session.adminId);
      if (!admin || admin.status !== 'active') {
        await store.revokeSession(session.id, nowMs);
        return unauthorized();
      }
      const accessToken = await o.platformJwt.signAccessToken({
        sub: admin.id,
        sid: session.id,
        login: admin.login,
        name: admin.displayName,
      });
      // The cookie never outlives the session's absolute end.
      const leftSeconds = Math.max(
        1,
        Math.floor(Number(session.expiresAtMs - BigInt(nowMs)) / 1000),
      );
      setRefreshCookie(reply, `${session.id}.${nextSecret}`, leftSeconds);
      return reply.code(200).send({
        accessToken,
        admin: { id: admin.id, login: admin.login, name: admin.displayName, role: admin.role },
      });
    },
  );

  app.post('/api/v1/platform/auth/logout', async (req, reply) => {
    if (rejectCsrf(req, reply)) return reply;
    const cookie = parseCookie(req.headers.cookie, REFRESH_COOKIE_NAME);
    const dot = cookie?.indexOf('.') ?? -1;
    if (cookie && dot !== -1) {
      const sessionId = uuid(cookie.slice(0, dot));
      const session = sessionId === null ? null : await store.getSession(sessionId);
      // Only the holder of the current secret can end the session.
      if (session && safeEqualHex(session.tokenHash, sha256Hex(cookie.slice(dot + 1)))) {
        await store.revokeSession(session.id, clock.nowMs());
        const admin = await store.getAdminById(session.adminId);
        if (admin) {
          await audit(req, { id: admin.id, login: admin.login }, 'auth.logout', 'ok');
        }
      }
    }
    clearRefreshCookie(reply);
    return reply.code(200).send({ success: true });
  });

  /**
   * Repeated confirmation: a fresh authenticator code opens the dangerous actions for a few minutes.
   * 403 (not 401) on a wrong code, so the client does not mistake it for an expired token.
   */
  app.post(
    '/api/v1/platform/auth/confirm',
    {
      preHandler: [requirePlatformAuth],
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const body = ConfirmBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const actor = actorOf(req);
      const nowMs = clock.nowMs();
      const admin = await store.getAdminById(actor.id);
      const refused = async (reason: string) => {
        await audit(req, actor, 'auth.confirm', 'denied', {}, { reason });
        return reply.code(403).send({ error: 'Forbidden', code: 'CODE_INVALID' });
      };
      if (!admin) return refused('unknown_admin');
      let step: bigint | null;
      try {
        step = verifyTotpCode(
          decryptTotpSecret(admin.totpSecretEnc, o.platformSecret),
          body.data.code,
          nowMs,
        );
      } catch {
        return refused('totp_secret_unreadable');
      }
      if (step === null) return refused('bad_code');
      const ok = await store.confirmSession({
        sessionId: req.platformAdmin!.sid,
        adminId: actor.id,
        step,
        untilMs: unixMsFromBigInt(BigInt(nowMs) + BigInt(CONFIRM_WINDOW_MS)),
        nowMs,
      });
      if (!ok) return refused('code_reused');
      await audit(req, actor, 'auth.confirm', 'ok', {}, {});
      return reply.code(200).send({ confirmedForSeconds: CONFIRM_WINDOW_MS / 1000 });
    },
  );

  app.get('/api/v1/platform/me', guarded, async (req, reply) => {
    const a = req.platformAdmin!;
    return reply
      .code(200)
      .send({ admin: { id: a.sub, login: a.login, name: a.name, role: a.role } });
  });

  // ------------------------------------------------------------------ server health

  /**
   * Whether the service itself is well: this process and the database behind it. What the panel
   * shows as a warning is decided here, so every screen and every operator sees the same thing.
   */
  app.get('/api/v1/platform/health', guarded, async (req, reply) => {
    const memory = process.memoryUsage();
    const api = {
      uptimeSec: Math.floor(process.uptime()),
      memoryMb: Math.round(memory.rss / 1_048_576),
      node: process.version,
    };
    const warnings: string[] = [];
    let database: (PlatformDatabaseHealth & { ok: true }) | { ok: false };
    try {
      const health = await store.getDatabaseHealth();
      database = { ok: true, ...health };
      if (health.latencyMs > HEALTH_DB_SLOW_MS) warnings.push('db_slow');
      if (
        health.connections !== null &&
        health.maxConnections !== null &&
        health.connections > health.maxConnections * HEALTH_DB_CONNECTIONS_SHARE
      ) {
        warnings.push('db_connections');
      }
    } catch (err) {
      // The error can name the host and the role: it goes to the log, not to the caller.
      req.log.error({ err }, 'platform health: database check failed');
      database = { ok: false };
      warnings.push('db_down');
    }
    if (api.uptimeSec < HEALTH_RECENT_RESTART_SEC) warnings.push('api_restarted');
    return reply.code(200).send({ api, database, warnings });
  });

  // ------------------------------------------------------------------ overview and lists

  app.get('/api/v1/platform/overview', guarded, async (_req, reply) => {
    const [totals, attention] = await Promise.all([
      store.getTotals(),
      store.getAttention({
        nowMs: o.clock.nowMs(),
        silentMs: ATTENTION_SILENT_MS,
        licenceMs: ATTENTION_LICENCE_MS,
        newMs: ATTENTION_NEW_MS,
        failedMs: ATTENTION_FAILED_MS,
      }),
    ]);
    return reply.code(200).send({
      totals,
      attention: {
        silentDevicesCount: attention.silentDevicesCount,
        silentDevices: attention.silentDevices.map((d) => ({
          ...d,
          lastSeenAtMs: Number(d.lastSeenAtMs),
        })),
        expiringLicencesCount: attention.expiringLicencesCount,
        expiringLicences: attention.expiringLicences.map((l) => ({
          ...l,
          validUntilMs: Number(l.validUntilMs),
        })),
        lockedUsers: attention.lockedUsers,
        newOrganizations: attention.newOrganizations,
        failedStaffLogins: attention.failedStaffLogins,
      },
    });
  });

  app.get('/api/v1/platform/organizations', guarded, async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply);
    const rows = await store.listOrganizations({
      ...(q.data.search ? { search: q.data.search } : {}),
      limit: q.data.limit,
      offset: q.data.offset,
    });
    return reply.code(200).send({
      organizations: rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        createdAtMs: Number(r.createdAtMs),
        stores: r.stores,
        users: r.users,
        activeDevices: r.activeDevices,
        lastDeviceSeenAtMs: ms(r.lastDeviceSeenAtMs),
        licencePlan: r.licencePlan,
        licenceValidUntilMs: ms(r.licenceValidUntilMs),
      })),
    });
  });

  app.post('/api/v1/platform/organizations', guarded, async (req, reply) => {
    const body = CreateOrganizationBody.safeParse(req.body);
    if (!body.success) return badRequest(reply);
    let ownerLogin: string;
    try {
      ownerLogin = normalizeCloudLogin(body.data.ownerLogin);
    } catch {
      return badRequest(reply);
    }
    if (await store.isLoginTaken(ownerLogin)) {
      return reply.code(409).send({ error: 'Conflict', code: 'LOGIN_TAKEN' });
    }
    const nowMs = clock.nowMs();
    const organizationId = o.idGen.nextId();
    const ownerUserId = o.idGen.nextId();
    // The first password is generated here and shown once; it is never logged or stored in clear.
    const temporaryPassword = randomBytes(12).toString('base64url');
    try {
      await o.tenantStore.createOrganizationWithStoreAndOwner({
        organizationId,
        storeId: o.idGen.nextId(),
        ownerUserId,
        loginIdentityId: o.idGen.nextId(),
        organizationName: body.data.name,
        storeName: body.data.storeName,
        storeCode: body.data.storeCode,
        ownerUsername: body.data.ownerName,
        ownerLogin,
        passwordHash: await argon2.hash(temporaryPassword),
        nowMs,
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return reply.code(409).send({ error: 'Conflict', code: 'LOGIN_TAKEN' });
      }
      throw err;
    }
    await audit(
      req,
      actorOf(req),
      'organization.create',
      'ok',
      { orgId: organizationId, type: 'organization', id: organizationId },
      { name: body.data.name, ownerLogin },
    );
    return reply.code(201).send({
      organization: { id: organizationId, name: body.data.name, status: 'active' },
      owner: { id: ownerUserId, login: ownerLogin, temporaryPassword },
    });
  });

  app.get<{ Params: { id: string } }>(
    '/api/v1/platform/organizations/:id',
    guarded,
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      if (orgId === null) return badRequest(reply);
      const org = await store.getOrganization(orgId);
      if (!org) return notFound(reply);
      const nowMs = clock.nowMs();
      const [stores, users, devices, status, usage, invoices] = await Promise.all([
        store.listStores(orgId),
        store.listUsers({ organizationId: orgId, limit: 200, offset: 0, nowMs }),
        store.listDevices(orgId),
        o.licenceService.getStatus(orgId, nowMs),
        o.licenceService.getUsage(orgId),
        o.licenceStore.listInvoices(orgId),
      ]);
      return reply.code(200).send({
        organization: {
          id: org.id,
          name: org.name,
          status: org.status,
          createdAtMs: Number(org.createdAtMs),
        },
        stores: stores.map((s) => ({ ...s, createdAtMs: Number(s.createdAtMs) })),
        users: users.map((u) => ({
          id: u.id,
          username: u.username,
          login: u.login,
          role: u.role,
          status: u.status,
          lockedUntilMs: ms(u.lockedUntilMs),
          createdAtMs: Number(u.createdAtMs),
          activeSessions: u.activeSessions,
          lastSessionAtMs: ms(u.lastSessionAtMs),
        })),
        devices: devices.map((d) => ({ ...d, lastSeenAtMs: Number(d.lastSeenAtMs) })),
        licence: {
          state: status.state,
          plan: status.plan,
          limits: status.limits,
          endsAtMs: status.endsAtMs === null ? null : Number(status.endsAtMs),
          daysLeft: status.daysLeft,
          invalidLicence: status.invalidLicence,
          usage,
        },
        invoices: invoices.map((i) => ({
          period: i.period,
          plan: i.plan,
          amountTiyin: i.amountTiyin.toString(),
          status: i.status,
          paidAtMs: ms(i.paidAtMs),
        })),
      });
    },
  );

  // ------------------------------------------------------------------ organization control

  const setOrgStatus = (status: 'active' | 'blocked', action: string) =>
    async function handler(
      req: FastifyRequest<{ Params: { id: string } }>,
      reply: FastifyReply,
    ): Promise<FastifyReply> {
      const orgId = uuid(req.params.id);
      const body = ReasonBody.safeParse(req.body);
      if (orgId === null || !body.success) return badRequest(reply);
      const previous = await store.setOrganizationStatus(orgId, status, clock.nowMs());
      if (previous === null) return notFound(reply);
      o.onOrganizationStatusChanged?.(orgId);
      await audit(
        req,
        actorOf(req),
        action,
        'ok',
        { orgId, type: 'organization', id: orgId },
        { reason: body.data.reason, previous },
      );
      return reply.code(200).send({ id: orgId, status });
    };

  app.post<{ Params: { id: string } }>(
    '/api/v1/platform/organizations/:id/block',
    confirmed,
    setOrgStatus('blocked', 'organization.block'),
  );
  app.post<{ Params: { id: string } }>(
    '/api/v1/platform/organizations/:id/unblock',
    confirmed,
    setOrgStatus('active', 'organization.unblock'),
  );

  /**
   * "Enter the organization": a short cabinet token as the organization's owner, so the superadmin
   * can see and fix anything the owner can. It cannot be refreshed, carries the superadmin's id
   * (`imp`), and the journal entry is written BEFORE the token is handed out.
   */
  app.post<{ Params: { id: string } }>(
    '/api/v1/platform/organizations/:id/enter',
    {
      preHandler: [requirePlatformAuth, requireFreshCode],
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      const body = ReasonBody.safeParse(req.body);
      if (orgId === null || !body.success) return badRequest(reply);
      const org = await store.getOrganization(orgId);
      if (!org) return notFound(reply);
      const owner = await store.getActiveOwner(orgId);
      if (!owner) {
        return reply.code(409).send({ error: 'Conflict', code: 'NO_ACTIVE_OWNER' });
      }
      const admin = req.platformAdmin!;
      await audit(
        req,
        actorOf(req),
        'organization.enter',
        'ok',
        { orgId, type: 'user', id: owner.id },
        { reason: body.data.reason, ttl: PLATFORM_ENTER_TOKEN_TTL },
      );
      const accessToken = await o.cabinetJwt.signAccessToken(
        { sub: owner.id, org: orgId, role: 'owner', name: owner.username, imp: admin.sub },
        PLATFORM_ENTER_TOKEN_TTL,
      );
      return reply.code(200).send({
        accessToken,
        expiresIn: PLATFORM_ENTER_TOKEN_TTL,
        organization: { id: org.id, name: org.name },
        user: { id: owner.id, organizationId: orgId, role: 'owner', name: owner.username },
      });
    },
  );

  // ------------------------------------------------------------------ licences and invoices

  app.post<{ Params: { id: string } }>(
    '/api/v1/platform/organizations/:id/licences',
    confirmed,
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      const body = LicenceBody.safeParse(req.body);
      if (orgId === null || !body.success) return badRequest(reply);
      if (!(await store.getOrganization(orgId))) return notFound(reply);
      let env: ReturnType<typeof verifyLicence>;
      try {
        // Signature, organization and validity are checked against the trusted keys, exactly as the
        // `licence import` CLI does: the panel cannot invent a licence.
        env = verifyLicence(
          body.data.envelope,
          orgId,
          o.trustedLicenceKeys,
          nodeEd25519LicenceVerifier,
        );
      } catch (err) {
        await audit(
          req,
          actorOf(req),
          'licence.import',
          'denied',
          { orgId, type: 'licence' },
          { reason: err instanceof Error ? err.message.slice(0, 200) : 'invalid' },
        );
        return reply.code(422).send({ error: 'Unprocessable Entity', code: 'LICENCE_INVALID' });
      }
      const saved = await o.licenceStore.saveLicence({
        organizationId: orgId,
        licenceId: env.payload.licenceId,
        plan: env.payload.plan,
        envelope: body.data.envelope,
        validFromMs: env.payload.validFromMs,
        validUntilMs: env.payload.validUntilMs,
        nowMs: clock.nowMs(),
      });
      await audit(
        req,
        actorOf(req),
        'licence.import',
        'ok',
        { orgId, type: 'licence', id: env.payload.licenceId },
        { plan: env.payload.plan, alreadyImported: !saved },
      );
      return reply.code(200).send({
        licenceId: env.payload.licenceId,
        plan: env.payload.plan,
        imported: saved,
      });
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/platform/organizations/:id/invoices',
    guarded,
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      const body = InvoiceBody.safeParse(req.body);
      if (orgId === null || !body.success) return badRequest(reply);
      if (!(await store.getOrganization(orgId))) return notFound(reply);
      const nowMs = clock.nowMs();
      const status = await o.licenceService.getStatus(orgId, nowMs);
      if (status.plan === null || status.state === 'expired') {
        return reply.code(409).send({ error: 'Conflict', code: 'NO_BILLABLE_LICENCE' });
      }
      const amountTiyin = PLAN_CATALOG[status.plan].monthlyPriceTiyin;
      const issued = await o.licenceStore.issueInvoice({
        organizationId: orgId,
        period: body.data.period,
        plan: status.plan,
        amountTiyin,
        nowMs,
      });
      await audit(
        req,
        actorOf(req),
        'invoice.issue',
        'ok',
        { orgId, type: 'invoice', id: body.data.period },
        { plan: status.plan, amountTiyin: amountTiyin.toString(), alreadyIssued: !issued },
      );
      return reply.code(200).send({ period: body.data.period, plan: status.plan, issued });
    },
  );

  app.post<{ Params: { id: string; period: string } }>(
    '/api/v1/platform/organizations/:id/invoices/:period/paid',
    confirmed,
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      const period = InvoiceBody.safeParse({ period: req.params.period });
      if (orgId === null || !period.success) return badRequest(reply);
      const ok = await o.licenceStore.markInvoicePaid(orgId, period.data.period, clock.nowMs());
      if (!ok) return notFound(reply);
      await audit(req, actorOf(req), 'invoice.paid', 'ok', {
        orgId,
        type: 'invoice',
        id: period.data.period,
      });
      return reply.code(200).send({ period: period.data.period, status: 'paid' });
    },
  );

  // ------------------------------------------------------------------ cabinet users

  app.get('/api/v1/platform/users', guarded, async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply);
    const rows = await store.listUsers({
      ...(q.data.search ? { search: q.data.search } : {}),
      limit: q.data.limit,
      offset: q.data.offset,
      nowMs: clock.nowMs(),
    });
    return reply.code(200).send({
      users: rows.map((u) => ({
        id: u.id,
        organizationId: u.organizationId,
        organizationName: u.organizationName,
        username: u.username,
        login: u.login,
        role: u.role,
        status: u.status,
        lockedUntilMs: ms(u.lockedUntilMs),
        createdAtMs: Number(u.createdAtMs),
        activeSessions: u.activeSessions,
        lastSessionAtMs: ms(u.lastSessionAtMs),
      })),
    });
  });

  const setUserStatus = (status: 'active' | 'blocked', action: string) =>
    async function handler(
      req: FastifyRequest<{ Params: { id: string; userId: string } }>,
      reply: FastifyReply,
    ): Promise<FastifyReply> {
      const orgId = uuid(req.params.id);
      const userId = uuid(req.params.userId);
      const body = ReasonBody.safeParse(req.body);
      if (orgId === null || userId === null || !body.success) return badRequest(reply);
      const previous = await store.setUserStatus(orgId, userId, status, clock.nowMs());
      if (previous === null) return notFound(reply);
      await audit(
        req,
        actorOf(req),
        action,
        'ok',
        { orgId, type: 'user', id: userId },
        { reason: body.data.reason, previous },
      );
      return reply.code(200).send({ id: userId, status });
    };

  /**
   * Signs a cabinet user out everywhere (a lost phone, a shared computer): every sign-in that could
   * still be continued is ended, the password and the account stay as they are.
   */
  app.post<{ Params: { id: string; userId: string } }>(
    '/api/v1/platform/organizations/:id/users/:userId/sessions/revoke',
    guarded,
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      const userId = uuid(req.params.userId);
      const body = ReasonBody.safeParse(req.body);
      if (orgId === null || userId === null || !body.success) return badRequest(reply);
      const revoked = await store.revokeUserSessions(orgId, userId, clock.nowMs());
      if (revoked === null) return notFound(reply);
      await audit(
        req,
        actorOf(req),
        'user.sessions_revoke',
        'ok',
        { orgId, type: 'user', id: userId },
        { reason: body.data.reason, revoked },
      );
      return reply.code(200).send({ id: userId, revoked });
    },
  );

  app.post<{ Params: { id: string; userId: string } }>(
    '/api/v1/platform/organizations/:id/users/:userId/block',
    confirmed,
    setUserStatus('blocked', 'user.block'),
  );
  app.post<{ Params: { id: string; userId: string } }>(
    '/api/v1/platform/organizations/:id/users/:userId/unblock',
    guarded,
    setUserStatus('active', 'user.unblock'),
  );

  /**
   * Replaces a cabinet user's password with a generated one-time password that is shown to the
   * superadmin once. Every browser of that user is signed out.
   */
  app.post<{ Params: { id: string; userId: string } }>(
    '/api/v1/platform/organizations/:id/users/:userId/reset-password',
    {
      preHandler: [requirePlatformAuth, requireFreshCode],
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      const userId = uuid(req.params.userId);
      const body = ReasonBody.safeParse(req.body);
      if (orgId === null || userId === null || !body.success) return badRequest(reply);
      const user = await store.getUser(orgId, userId);
      if (!user) return notFound(reply);
      const temporaryPassword = randomBytes(12).toString('base64url');
      const hash = await argon2.hash(temporaryPassword);
      // Journal first: a password is never changed without a record of who did it and why.
      await audit(
        req,
        actorOf(req),
        'user.reset_password',
        'ok',
        { orgId, type: 'user', id: userId },
        { reason: body.data.reason, role: user.role },
      );
      const changed = await store.resetUserPassword(orgId, userId, hash, clock.nowMs());
      if (!changed) {
        await audit(req, actorOf(req), 'user.reset_password', 'error', {
          orgId,
          type: 'user',
          id: userId,
        });
        return reply.code(409).send({ error: 'Conflict', code: 'NO_LOGIN_IDENTITY' });
      }
      return reply.code(200).send({ id: userId, temporaryPassword });
    },
  );

  // ------------------------------------------------------------------ devices

  const setDeviceStatus = (status: 'active' | 'blocked', action: string) =>
    async function handler(
      req: FastifyRequest<{ Params: { id: string; deviceId: string } }>,
      reply: FastifyReply,
    ): Promise<FastifyReply> {
      const orgId = uuid(req.params.id);
      const deviceRowId = uuid(req.params.deviceId);
      const body = ReasonBody.safeParse(req.body);
      if (orgId === null || deviceRowId === null || !body.success) return badRequest(reply);
      const previous = await store.setDeviceStatus(orgId, deviceRowId, status, clock.nowMs());
      if (previous === null) return notFound(reply);
      await audit(
        req,
        actorOf(req),
        action,
        'ok',
        { orgId, type: 'device', id: deviceRowId },
        { reason: body.data.reason, previous },
      );
      return reply.code(200).send({ id: deviceRowId, status });
    };

  app.post<{ Params: { id: string; deviceId: string } }>(
    '/api/v1/platform/organizations/:id/devices/:deviceId/block',
    guarded,
    setDeviceStatus('blocked', 'device.block'),
  );
  app.post<{ Params: { id: string; deviceId: string } }>(
    '/api/v1/platform/organizations/:id/devices/:deviceId/unblock',
    guarded,
    setDeviceStatus('active', 'device.unblock'),
  );

  // ------------------------------------------------------------------ business types (stage 10)

  const businessTypes = o.businessTypes;
  if (businessTypes !== undefined) {
    app.get('/api/v1/platform/business-types', guarded, async (_req, reply) => {
      const rows = await businessTypes.listBusinessTypes(false);
      return reply
        .code(200)
        .send({ businessTypes: rows.map(toBusinessTypeDto), moduleCatalog: MODULE_CATALOG });
    });

    /**
     * Creates or changes a business type (a template of modules). Its settings preset may only
     * name settings a merchant could set for itself, with values that fit them.
     */
    app.post('/api/v1/platform/business-types', confirmed, async (req, reply) => {
      const body = SaveBusinessTypeBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const preset = body.data.settingsPreset ?? {};
      const badPreset: string[] = [];
      for (const [key, value] of Object.entries(preset)) {
        const def = o.settings?.registry.setting(key);
        const fits =
          def !== undefined &&
          def.merchantEditable === true &&
          def.scopes.includes('organization') &&
          def.schema.safeParse(value).success;
        if (!fits) badPreset.push(key);
      }
      if (badPreset.length > 0) {
        return reply.code(400).send({
          error: 'Validation Error',
          code: 'PRESET_INVALID',
          details: { keys: badPreset },
        });
      }
      const modules = [...new Set(body.data.modules)];
      const { row, created } = await businessTypes.saveBusinessType({
        key: body.data.key,
        nameJson: JSON.stringify(body.data.name),
        modulesJson: JSON.stringify(modules),
        requiredDocumentsJson: JSON.stringify(body.data.requiredDocuments),
        settingsPresetJson: JSON.stringify(preset),
        sortOrder: body.data.sortOrder ?? 0,
        isActive: body.data.isActive,
        nowMs: clock.nowMs(),
      });
      await audit(
        req,
        actorOf(req),
        created ? 'business_type.create' : 'business_type.update',
        'ok',
        { type: 'business_type', id: row.key },
        {
          modules: modules.join(','),
          active: body.data.isActive,
          preset: Object.keys(preset).join(','),
          reason: body.data.reason,
        },
      );
      return reply.code(created ? 201 : 200).send({ businessType: toBusinessTypeDto(row) });
    });
  }

  // ------------------------------------------------------------------ legal documents

  const legal = o.legal;
  if (legal) {
    const legalActor = (req: FastifyRequest) => {
      const a = req.platformAdmin!;
      return { id: `platform_admin:${a.sub}`, name: a.name };
    };
    const legalRefused = (reply: FastifyReply, err: unknown) => {
      if (err instanceof LegalError) {
        return reply
          .code(err.statusCode === 404 ? 404 : 400)
          .send({ error: 'Bad Request', code: `LEGAL_${err.code}`, message: err.message });
      }
      throw err;
    };
    const localizedText = (raw: string | null): Record<string, string> => {
      if (raw === null) return {};
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        return Object.fromEntries(
          Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
        );
      } catch {
        return {};
      }
    };
    const versionView = (v: LegalVersionRow) => ({
      id: v.id,
      kind: v.kind,
      version: v.version,
      status: v.status,
      title: localizedText(v.titleJson),
      changeSummary: localizedText(v.changeSummaryJson),
      contentHash: v.contentHash,
      requiresReconsent: v.requiresReconsent,
      effectiveFromMs: v.effectiveFromMs === null ? null : Number(v.effectiveFromMs),
      createdAtMs: Number(v.createdAtMs),
      createdByName: v.createdByName,
      publishedAtMs: v.publishedAtMs === null ? null : Number(v.publishedAtMs),
      publishedByName: v.publishedByName,
      withdrawnAtMs: v.withdrawnAtMs === null ? null : Number(v.withdrawnAtMs),
    });

    /** Every version of every document, without the texts; whether people are asked to accept. */
    app.get('/api/v1/platform/legal', guarded, async (_req, reply) => {
      const [versions, enabled] = await Promise.all([legal.listVersions(), legal.isEnabled()]);
      return reply.code(200).send({ enabled, versions: versions.map(versionView) });
    });

    /** One version with its full text, in every language it has. */
    app.get<{ Params: { id: string } }>(
      '/api/v1/platform/legal/versions/:id',
      guarded,
      async (req, reply) => {
        const id = uuid(req.params.id);
        if (id === null) return badRequest(reply);
        const row = (await legal.listVersions()).find((v) => v.id === id);
        if (!row) return notFound(reply);
        return reply.code(200).send({ ...versionView(row), body: localizedText(row.bodyJson) });
      },
    );

    /** Creates or replaces the draft of the next version of a document. */
    app.post('/api/v1/platform/legal/draft', confirmed, async (req, reply) => {
      const body = LegalDraftBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      try {
        const row = await legal.saveDraft(body.data.document as LegalDraftInput, legalActor(req));
        await audit(
          req,
          actorOf(req),
          'legal.draft',
          'ok',
          { type: 'legal_document', id: row.kind },
          { reason: body.data.reason, version: row.version, contentHash: row.contentHash },
        );
        return reply.code(200).send(versionView(row));
      } catch (err) {
        return legalRefused(reply, err);
      }
    });

    /** Publishes a document's draft. From then on its text cannot change. */
    app.post('/api/v1/platform/legal/publish', confirmed, async (req, reply) => {
      const body = LegalPublishBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const { kind, reason } = body.data;
      const urgent = body.data.urgent === true;
      try {
        const row = await legal.publish({
          kind,
          actor: legalActor(req),
          ...(urgent ? { urgent: true } : {}),
          ...(body.data.effectiveFromMs !== undefined
            ? { effectiveFromMs: unixMsFromBigInt(BigInt(body.data.effectiveFromMs)) }
            : {}),
        });
        await audit(
          req,
          actorOf(req),
          'legal.publish',
          'ok',
          { type: 'legal_document', id: kind },
          {
            reason,
            urgent,
            version: row.version,
            contentHash: row.contentHash,
            effectiveFromMs: Number(row.effectiveFromMs ?? 0n),
          },
        );
        return reply.code(200).send(versionView(row));
      } catch (err) {
        return legalRefused(reply, err);
      }
    });

    /** Takes a wrongly published version out of use; consents given to it stop counting. */
    app.post<{ Params: { id: string } }>(
      '/api/v1/platform/legal/versions/:id/withdraw',
      confirmed,
      async (req, reply) => {
        const id = uuid(req.params.id);
        const body = ReasonBody.safeParse(req.body);
        if (id === null || !body.success) return badRequest(reply);
        try {
          const row = await legal.withdraw(id, legalActor(req));
          await audit(
            req,
            actorOf(req),
            'legal.withdraw',
            'ok',
            { type: 'legal_document', id: row.kind },
            { reason: body.data.reason, version: row.version },
          );
          return reply.code(200).send(versionView(row));
        } catch (err) {
          return legalRefused(reply, err);
        }
      },
    );

    /** Placeholder drafts for the documents that have no version yet. Nothing is published. */
    app.post('/api/v1/platform/legal/seed', confirmed, async (req, reply) => {
      const body = ReasonBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const created = await legal.seedPlaceholders(legalActor(req));
      await audit(
        req,
        actorOf(req),
        'legal.seed',
        'ok',
        { type: 'legal_document' },
        { reason: body.data.reason, created: created.join(',').slice(0, 300) },
      );
      return reply.code(200).send({ created });
    });
  }

  // ------------------------------------------------------------------ support desk

  /**
   * A support note about an organization (a call, a message, what was done). It is a journal
   * entry, so it carries its author and time and can never be edited or removed.
   */
  app.post<{ Params: { id: string } }>(
    '/api/v1/platform/organizations/:id/notes',
    guarded,
    async (req, reply) => {
      const orgId = uuid(req.params.id);
      const body = SupportNoteBody.safeParse(req.body);
      if (orgId === null || !body.success) return badRequest(reply);
      if (!(await store.getOrganization(orgId))) return notFound(reply);
      await audit(
        req,
        actorOf(req),
        'support.note',
        'ok',
        { orgId, type: 'organization', id: orgId },
        { text: body.data.text, contact: body.data.contact || null },
      );
      return reply.code(201).send({ organizationId: orgId });
    },
  );

  // ------------------------------------------------------------------ platform staff

  app.get('/api/v1/platform/staff', guarded, async (req, reply) => {
    const rows = await store.listAdmins();
    return reply.code(200).send({
      staff: rows.map((r) => ({
        id: r.id,
        login: r.login,
        name: r.displayName,
        status: r.status,
        role: r.role,
        lastLoginAtMs: ms(r.lastLoginAtMs),
        self: r.id === req.platformAdmin!.sub,
      })),
    });
  });

  /**
   * New credentials for a staff member: a generated password and a new authenticator secret, sent
   * back exactly once (the panel shows the secret as a QR code). Nothing readable is stored.
   */
  const issueStaffCredentials = async (
    login: string,
    displayName: string,
    role?: PlatformAdminRole,
  ) => {
    const password = randomBytes(18).toString('base64url');
    const secret = generateTotpSecret();
    await store.upsertAdmin({
      login,
      displayName,
      passwordHash: await argon2.hash(password),
      totpSecretEnc: encryptTotpSecret(secret, o.platformSecret),
      ...(role ? { role } : {}),
      nowMs: clock.nowMs(),
    });
    return {
      login,
      password,
      totpSecret: secret,
      totpUri: totpProvisioningUri({ secretBase32: secret, login, issuer: 'Guzar Platform' }),
    };
  };

  app.post('/api/v1/platform/staff', confirmed, async (req, reply) => {
    const body = CreateStaffBody.safeParse(req.body);
    if (!body.success) return badRequest(reply);
    const { login, name, role, reason } = body.data;
    if (await store.findAdminByLogin(login)) {
      return reply.code(409).send({ error: 'Conflict', code: 'LOGIN_TAKEN' });
    }
    const credentials = await issueStaffCredentials(login, name, role);
    await audit(
      req,
      actorOf(req),
      'platform_admin.create',
      'ok',
      { type: 'platform_admin', id: login },
      { reason, role },
    );
    return reply.code(201).send(credentials);
  });

  /** A staff member never changes their own account here: that would end the session mid-action. */
  const staffTarget = async (req: FastifyRequest<{ Params: { login: string } }>) => {
    const login = req.params.login.trim().toLowerCase();
    if (!STAFF_LOGIN.test(login)) return null;
    return store.findAdminByLogin(login);
  };
  const selfRefused = (reply: FastifyReply) =>
    reply.code(409).send({ error: 'Conflict', code: 'STAFF_SELF' });

  app.post<{ Params: { login: string } }>(
    '/api/v1/platform/staff/:login/reset',
    confirmed,
    async (req, reply) => {
      const body = ReasonBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const target = await staffTarget(req);
      if (!target) return notFound(reply);
      if (target.id === req.platformAdmin!.sub) return selfRefused(reply);
      const credentials = await issueStaffCredentials(target.login, target.displayName);
      await audit(
        req,
        actorOf(req),
        'platform_admin.reset',
        'ok',
        { type: 'platform_admin', id: target.login },
        { reason: body.data.reason },
      );
      return reply.code(200).send(credentials);
    },
  );

  const setStaffStatus = (status: 'active' | 'disabled', action: string) =>
    async function handler(
      req: FastifyRequest<{ Params: { login: string } }>,
      reply: FastifyReply,
    ): Promise<FastifyReply> {
      const body = ReasonBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const target = await staffTarget(req);
      if (!target) return notFound(reply);
      if (target.id === req.platformAdmin!.sub) return selfRefused(reply);
      await store.setAdminStatus(target.login, status, clock.nowMs());
      await audit(
        req,
        actorOf(req),
        action,
        'ok',
        { type: 'platform_admin', id: target.login },
        { reason: body.data.reason, previous: target.status },
      );
      return reply.code(200).send({ login: target.login, status });
    };

  app.post<{ Params: { login: string } }>(
    '/api/v1/platform/staff/:login/role',
    confirmed,
    async (req, reply) => {
      const body = RoleBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const target = await staffTarget(req);
      if (!target) return notFound(reply);
      if (target.id === req.platformAdmin!.sub) return selfRefused(reply);
      const previous = await store.setAdminRole(target.login, body.data.role, clock.nowMs());
      await audit(
        req,
        actorOf(req),
        'platform_admin.role',
        'ok',
        { type: 'platform_admin', id: target.login },
        { reason: body.data.reason, previous, role: body.data.role },
      );
      return reply.code(200).send({ login: target.login, role: body.data.role });
    },
  );

  app.post<{ Params: { login: string } }>(
    '/api/v1/platform/staff/:login/disable',
    confirmed,
    setStaffStatus('disabled', 'platform_admin.disable'),
  );
  app.post<{ Params: { login: string } }>(
    '/api/v1/platform/staff/:login/enable',
    confirmed,
    setStaffStatus('active', 'platform_admin.enable'),
  );

  // ------------------------------------------------------------------ shifts and the work report

  const ownShift = async (req: FastifyRequest) => {
    const me = req.platformAdmin!;
    const [shift, rules] = await Promise.all([store.getOpenShift(me.sub), shiftRules()]);
    return {
      shift: shift
        ? shiftView(
            shift,
            { login: me.login, name: me.name },
            Number(clock.nowMs()),
            rules.longShiftMs,
          )
        : null,
      idleMinutes: Math.round(rules.idleMs / 60_000),
    };
  };
  const shiftConflict = (reply: FastifyReply, code: string) =>
    reply.code(409).send({ error: 'Conflict', code });

  app.get('/api/v1/platform/shift', guarded, async (req, reply) =>
    reply.code(200).send(await ownShift(req)),
  );

  app.post('/api/v1/platform/shift/start', guarded, async (req, reply) => {
    const shift = await store.startShift(req.platformAdmin!.sub, clock.nowMs());
    if (!shift) return shiftConflict(reply, 'SHIFT_ALREADY_OPEN');
    await audit(req, actorOf(req), 'shift.start', 'ok', { type: 'shift', id: shift.id });
    return reply.code(201).send(await ownShift(req));
  });

  app.post('/api/v1/platform/shift/break', guarded, async (req, reply) => {
    const body = BreakBody.safeParse(req.body);
    if (!body.success) return badRequest(reply);
    const shift = await store.setShiftBreak(req.platformAdmin!.sub, body.data.on, clock.nowMs());
    if (!shift) return shiftConflict(reply, 'SHIFT_STATE');
    await audit(req, actorOf(req), body.data.on ? 'shift.break_start' : 'shift.break_end', 'ok', {
      type: 'shift',
      id: shift.id,
    });
    return reply.code(200).send(await ownShift(req));
  });

  app.post('/api/v1/platform/shift/end', guarded, async (req, reply) => {
    const shift = await store.endShift(req.platformAdmin!.sub, 'self', clock.nowMs());
    if (!shift) return shiftConflict(reply, 'SHIFT_NOT_OPEN');
    await audit(req, actorOf(req), 'shift.end', 'ok', { type: 'shift', id: shift.id });
    return reply.code(200).send(await ownShift(req));
  });

  /** Closes the shift of someone who forgot to; the reason stays in the journal. */
  app.post<{ Params: { login: string } }>(
    '/api/v1/platform/staff/:login/shift/end',
    guarded,
    async (req, reply) => {
      const body = ReasonBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const target = await staffTarget(req);
      if (!target) return notFound(reply);
      const shift = await store.endShift(target.id, 'superadmin', clock.nowMs());
      if (!shift) return shiftConflict(reply, 'SHIFT_NOT_OPEN');
      await audit(
        req,
        actorOf(req),
        'shift.force_end',
        'ok',
        { type: 'platform_admin', id: target.login },
        { reason: body.data.reason, shiftId: shift.id },
      );
      return reply.code(200).send({ login: target.login });
    },
  );

  /**
   * Who worked how much and did what in a period (the last 7 days when none is given). Counted
   * from the shifts that started in the period and from the audit journal, so nobody fills it in.
   */
  app.get('/api/v1/platform/staff/work', guarded, async (req, reply) => {
    const q = StaffWorkQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply);
    const nowMs = Number(clock.nowMs());
    const toMs = q.data.toMs ?? nowMs;
    const fromMs = q.data.fromMs ?? toMs - 7 * DAY_MS;
    if (fromMs >= toMs || toMs - fromMs > STAFF_WORK_MAX_RANGE_MS) return badRequest(reply);
    const period = { fromMs: BigInt(fromMs), toMs: BigInt(toMs) };
    const [admins, shifts, actions, rules] = await Promise.all([
      store.listAdmins(),
      store.listShifts(period),
      store.countStaffActions(period),
      shiftRules(),
    ]);
    const setting = async (definition: SettingDefinition<number>) =>
      o.settings ? o.settings.get(definition) : definition.defaultValue;
    const [firstResponseMinutes, resolveHoursNormal, resolveHoursUrgent, reopenDays, perHour] =
      await Promise.all([
        setting(STAFF_WORK_SETTINGS.firstResponseMinutes),
        setting(STAFF_WORK_SETTINGS.resolveHoursNormal),
        setting(STAFF_WORK_SETTINGS.resolveHoursUrgent),
        setting(STAFF_WORK_SETTINGS.reopenDays),
        setting(STAFF_WORK_SETTINGS.actionsPerHourLimit),
      ]);
    const report = buildStaffWork({
      people: admins.map((a) => ({
        id: a.id,
        login: a.login,
        name: a.displayName,
        role: a.role,
        status: a.status,
      })),
      shifts,
      actions,
      nowMs,
      longShiftMs: rules.longShiftMs,
      actionsPerHourLimit: perHour,
    });
    return reply.code(200).send({
      fromMs,
      toMs,
      targets: {
        idleMinutes: Math.round(rules.idleMs / 60_000),
        longShiftHours: Math.round(rules.longShiftMs / 3_600_000),
        firstResponseMinutes,
        resolveHoursNormal,
        resolveHoursUrgent,
        reopenDays,
        actionsPerHourLimit: perHour,
      },
      ...report,
    });
  });

  // ------------------------------------------------------------------ platform settings

  const settings = o.settings;
  if (settings) {
    const settingsActor = (req: FastifyRequest) => {
      const a = req.platformAdmin!;
      return { id: `platform_admin:${a.sub}`, name: a.name };
    };
    const settingsRefused = (reply: FastifyReply, err: unknown) => {
      if (err instanceof SettingsError) {
        return reply.code(400).send({ error: 'Bad Request', code: `SETTING_${err.code}` });
      }
      throw err;
    };

    /**
     * The scope a change is for. A region or an organization must exist: a value saved for an id
     * nobody has would sit in the table and never apply.
     */
    const resolveScope = async (
      raw: { kind: SettingScopeKind; id: string | null } | undefined,
    ): Promise<SettingScope | null> => {
      if (!raw || raw.kind === 'platform') {
        return raw && raw.id !== null ? null : { kind: 'platform', id: null };
      }
      const id = raw.id === null ? null : uuid(raw.id);
      if (id === null) return null;
      if (raw.kind === 'organization') {
        return (await store.getOrganization(id)) ? { kind: 'organization', id } : null;
      }
      return (await settings.regions()).some((r) => r.id === id) ? { kind: 'region', id } : null;
    };
    const scopeRefused = (reply: FastifyReply) =>
      reply.code(400).send({ error: 'Bad Request', code: 'SETTING_SCOPE_UNKNOWN' });
    const scopeTarget = (scope: SettingScope) =>
      scope.kind === 'organization' && scope.id !== null ? { orgId: scope.id } : {};

    /**
     * Everything that can be changed, with the value in force platform-wide or, when a region or
     * an organization is named, for that one. Credentials only as "set / not set".
     */
    app.get('/api/v1/platform/settings', guarded, async (req, reply) => {
      const q = SettingsQuery.safeParse(req.query);
      if (!q.success || (q.data.regionId && q.data.organizationId)) return badRequest(reply);
      const scope = await resolveScope(
        q.data.organizationId
          ? { kind: 'organization', id: q.data.organizationId }
          : q.data.regionId
            ? { kind: 'region', id: q.data.regionId }
            : undefined,
      );
      if (scope === null) return scopeRefused(reply);
      const [list, secrets] = await Promise.all([
        settings.describe({
          ...(scope.kind === 'region' ? { regionId: scope.id } : {}),
          ...(scope.kind === 'organization' ? { organizationId: scope.id } : {}),
        }),
        settings.describeSecrets(),
      ]);
      const secretScopes = new Map(
        settings.registry.listSecrets().map((d) => [d.key, d.scopes] as const),
      );
      return reply.code(200).send({
        scope,
        settings: list,
        secrets: secrets.map((s) => ({ ...s, scopes: secretScopes.get(s.key) ?? [] })),
      });
    });

    /** The regions a value can be set for. */
    app.get('/api/v1/platform/settings/regions', guarded, async (_req, reply) => {
      const regions = await settings.regions();
      return reply.code(200).send({
        regions: regions.map((r) => ({
          id: r.id,
          parentId: r.parentId,
          kind: r.kind,
          code: r.code,
          names: regionNames(r.nameJson),
          status: r.status,
        })),
      });
    });

    /** Every change of one setting at one scope, newest first: who, when, why. */
    app.get('/api/v1/platform/settings/history', guarded, async (req, reply) => {
      const q = SettingHistoryQuery.safeParse(req.query);
      if (!q.success) return badRequest(reply);
      const scope = await resolveScope({ kind: q.data.scopeKind, id: q.data.scopeId ?? null });
      if (scope === null) return scopeRefused(reply);
      try {
        const rows = await settings.history(q.data.key, scope);
        return reply.code(200).send({
          history: rows.map((row) => ({
            id: row.id,
            value: row.valueJson === null ? null : parseJson(row.valueJson),
            effectiveFromMs: Number(row.effectiveFromMs),
            createdAtMs: Number(row.createdAtMs),
            changedByName: row.changedByName,
            note: row.note,
            cancelledAtMs: row.cancelledAtMs === null ? null : Number(row.cancelledAtMs),
          })),
        });
      } catch (err) {
        return settingsRefused(reply, err);
      }
    });

    app.post('/api/v1/platform/settings', confirmed, async (req, reply) => {
      const body = SettingBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const { key, reason } = body.data;
      const value = body.data.value ?? null;
      const definition = settings.registry.setting(key);
      const noticeDays = definition?.minNoticeDays ?? 0;
      const urgent = body.data.urgent === true;
      const scope = await resolveScope(body.data.scope);
      if (scope === null) return scopeRefused(reply);
      try {
        const row = await settings.set({
          key,
          scope,
          value,
          actor: settingsActor(req),
          note: reason,
          ...(urgent ? { urgent: true } : {}),
          // A key with a notice period takes effect after it, unless the change is urgent.
          ...(noticeDays !== 0 && !urgent
            ? {
                effectiveFromMs: unixMsFromBigInt(
                  BigInt(clock.nowMs()) + BigInt(noticeDays * DAY_MS),
                ),
              }
            : {}),
        });
        await audit(
          req,
          actorOf(req),
          value === null ? 'setting.reset' : 'setting.change',
          'ok',
          { type: 'setting', id: key, ...scopeTarget(scope) },
          {
            reason,
            urgent,
            value: JSON.stringify(value).slice(0, 200),
            scope: scope.kind,
            ...(scope.id !== null ? { scopeId: scope.id } : {}),
          },
        );
        return reply.code(200).send({ key, effectiveFromMs: Number(row.effectiveFromMs) });
      } catch (err) {
        return settingsRefused(reply, err);
      }
    });

    app.post<{ Params: { id: string } }>(
      '/api/v1/platform/settings/pending/:id/cancel',
      confirmed,
      async (req, reply) => {
        const id = uuid(req.params.id);
        const body = ReasonBody.safeParse(req.body);
        if (id === null || !body.success) return badRequest(reply);
        try {
          await settings.cancelPending(id, settingsActor(req));
        } catch (err) {
          return settingsRefused(reply, err);
        }
        await audit(
          req,
          actorOf(req),
          'setting.cancel',
          'ok',
          { type: 'setting_change', id },
          { reason: body.data.reason },
        );
        return reply.code(200).send({ id });
      },
    );

    /** A provider credential: stored encrypted, never sent back, never written to the journal. */
    app.post('/api/v1/platform/settings/secret', confirmed, async (req, reply) => {
      const body = SecretBody.safeParse(req.body);
      if (!body.success) return badRequest(reply);
      const { key, value, reason } = body.data;
      const scope = await resolveScope(body.data.scope);
      if (scope === null) return scopeRefused(reply);
      try {
        await settings.setSecret({
          key,
          scope,
          value,
          actor: settingsActor(req),
        });
      } catch (err) {
        return settingsRefused(reply, err);
      }
      await audit(
        req,
        actorOf(req),
        value === null ? 'secret.remove' : 'secret.set',
        'ok',
        { type: 'secret', id: key, ...scopeTarget(scope) },
        { reason, scope: scope.kind, ...(scope.id !== null ? { scopeId: scope.id } : {}) },
      );
      return reply.code(200).send({ key, isSet: value !== null });
    });
  }

  // ------------------------------------------------------------------ audit journal

  app.get('/api/v1/platform/audit', guarded, async (req, reply) => {
    const q = AuditQuery.safeParse(req.query);
    if (!q.success) return badRequest(reply);
    const rows = await store.listAudit({
      ...(q.data.organizationId ? { organizationId: q.data.organizationId.toLowerCase() } : {}),
      ...(q.data.action ? { action: q.data.action } : {}),
      ...(q.data.beforeMs ? { beforeMs: BigInt(q.data.beforeMs) } : {}),
      limit: q.data.limit,
    });
    return reply.code(200).send({
      entries: rows.map((r) => {
        let details: unknown = {};
        try {
          details = JSON.parse(r.detailsJson);
        } catch {
          // keep {}
        }
        return {
          id: r.id,
          createdAtMs: Number(r.createdAtMs),
          adminId: r.adminId,
          adminLogin: r.adminLogin,
          action: r.action,
          outcome: r.outcome,
          targetOrgId: r.targetOrgId,
          targetType: r.targetType,
          targetId: r.targetId,
          ip: r.ip,
          userAgent: r.userAgent,
          details,
        };
      }),
    });
  });

  o.extend?.({ guarded, confirmed, actorOf, audit });
}
