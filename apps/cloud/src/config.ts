import { isIP } from 'node:net';
import { z } from 'zod';

function isIpOrCidr(entry: string): boolean {
  const [address, prefix, ...rest] = entry.split('/');
  if (rest.length > 0 || address === undefined) return false;
  const family = isIP(address);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

export const CloudConfigSchema = z.object({
  host: z.string().default('0.0.0.0'),
  port: z.coerce.number().int().positive().default(4000),
  databaseUrl: z.string().min(1, 'DATABASE_URL is required'),
  jwtSecret: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  corsOrigins: z
    .string()
    .default('*')
    .transform((val) => val.split(',').map((s) => s.trim())),
  nodeEnv: z.enum(['development', 'test', 'production']).default('development'),
  /**
   * Which peers may tell the API the client's address in X-Forwarded-For (env TRUST_PROXY: comma
   * separated addresses or CIDR ranges, e.g. the private network of the Caddy container). Empty =
   * nobody is trusted and `req.ip` is the socket peer. Behind a reverse proxy without it every
   * request has the proxy's address and the per-address rate limits become one limit shared by the
   * whole platform.
   */
  trustProxy: z
    .string()
    .default('')
    .transform((val) =>
      val
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== ''),
    )
    .refine((list) => list.every(isIpOrCidr), {
      message: 'TRUST_PROXY: comma separated IP addresses or CIDR ranges',
    }),
  appDbPassword: z.string().optional(),
  /**
   * T2.8 Telegram bot. Disabled unless both the token and the webhook secret are set (env only,
   * never committed). The secret must match Telegram's X-Telegram-Bot-Api-Secret-Token header.
   */
  telegramBotToken: z.string().optional(),
  telegramWebhookSecret: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,256}$/, 'TELEGRAM_WEBHOOK_SECRET: 32-256 chars [A-Za-z0-9_-]')
    .optional(),
  telegramBotUsername: z
    .string()
    .regex(/^[A-Za-z0-9_]{5,32}$/)
    .optional(),
  /** Local hour (store time zone) for the owner's daily digest. */
  telegramDigestHour: z.coerce.number().int().min(0).max(23).default(21),
  /** Local hour for customer debt reminders (at most once a week per customer). */
  telegramReminderHour: z.coerce.number().int().min(0).max(23).default(10),
  /**
   * C24: public https origin of the cabinet / online shop (e.g. https://guzar.example.uz). The bot
   * opens `<origin>/s/<slug>` as a Telegram Mini App. Without it the bot has no shop button.
   */
  publicBaseUrl: z
    .string()
    .regex(/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/, 'PUBLIC_BASE_URL: https origin without a path')
    .optional(),
  /**
   * C27 cloud kassa control (all three or none, env only): the kassa container's control channel
   * on the private network, its shared secret, and the organization that owns the kassa.
   */
  cloudKassaUrl: z
    .string()
    .regex(/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/, 'CLOUD_KASSA_URL: http(s) origin without a path')
    .optional(),
  cloudKassaToken: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,256}$/, 'CLOUD_KASSA_TOKEN: 32-256 chars [A-Za-z0-9_-]')
    .optional(),
  cloudKassaOrgId: z.string().uuid('CLOUD_KASSA_ORG_ID must be a uuid').optional(),
  /**
   * Phase 0 unified account (phone + one-time code). `off` (default): the `/api/v1/account`
   * endpoints do not exist. `test`: no message is sent and the API answers with the code itself,
   * for staging and for the time before an SMS provider is chosen.
   */
  identityCodeChannel: z.enum(['off', 'test']).default('off'),
  /** Must be exactly `staging-only` to allow the `test` channel when NODE_ENV=production. */
  identityTestCodesAck: z.string().optional(),
  /**
   * Key material for provider credentials entered in the platform panel (stored encrypted in
   * the database). Without it everything works except storing and reading such credentials.
   */
  settingsSecretKey: z
    .string()
    .min(32, 'SETTINGS_SECRET_KEY must be at least 32 characters')
    .optional(),
  /**
   * Platform superadmin panel (both or none, env only). The panel's API exists only when both are
   * set: a connection string for the separate `mezon_platform` database role, and a signing secret
   * of its own (never the cabinet's JWT_SECRET).
   */
  platformDatabaseUrl: z.string().min(1).optional(),
  platformJwtSecret: z
    .string()
    .min(32, 'PLATFORM_JWT_SECRET must be at least 32 characters')
    .optional(),
  /**
   * Optional comma-separated list of client IP addresses allowed to use the platform panel. Empty =
   * any address. Needs the real client IP (a correctly configured proxy), otherwise it locks
   * everybody out, which is the safe direction.
   */
  platformAllowedIps: z
    .string()
    .default('')
    .transform((val) =>
      val
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0),
    ),
});

export type CloudConfig = z.infer<typeof CloudConfigSchema>;

export function loadCloudConfig(env: NodeJS.ProcessEnv = process.env): CloudConfig {
  const result = CloudConfigSchema.safeParse({
    host: env.HOST,
    port: env.PORT,
    databaseUrl: env.DATABASE_URL,
    jwtSecret: env.JWT_SECRET,
    corsOrigins: env.CORS_ORIGINS,
    nodeEnv: env.NODE_ENV,
    trustProxy: env.TRUST_PROXY,
    appDbPassword: env.MEZON_APP_DB_PASSWORD,
    telegramBotToken: env.TELEGRAM_BOT_TOKEN || undefined,
    telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET || undefined,
    telegramBotUsername: env.TELEGRAM_BOT_USERNAME || undefined,
    telegramDigestHour: env.TELEGRAM_DIGEST_HOUR,
    telegramReminderHour: env.TELEGRAM_REMINDER_HOUR,
    publicBaseUrl: env.PUBLIC_BASE_URL || undefined,
    cloudKassaUrl: env.CLOUD_KASSA_URL || undefined,
    cloudKassaToken: env.CLOUD_KASSA_TOKEN || undefined,
    cloudKassaOrgId: env.CLOUD_KASSA_ORG_ID?.toLowerCase() || undefined,
    identityCodeChannel: env.IDENTITY_CODE_CHANNEL || undefined,
    identityTestCodesAck: env.IDENTITY_TEST_CODES_ACK || undefined,
    settingsSecretKey: env.SETTINGS_SECRET_KEY || undefined,
    platformDatabaseUrl: env.PLATFORM_DATABASE_URL || undefined,
    platformJwtSecret: env.PLATFORM_JWT_SECRET || undefined,
    platformAllowedIps: env.PLATFORM_ALLOWED_IPS,
  });

  if (!result.success) {
    const errorDetails = result.error.issues
      .map((e) => `${e.path.join('.')}: ${e.message}`)
      .join(', ');
    throw new Error(`Invalid Cloud configuration: ${errorDetails}`);
  }

  if (
    (result.data.telegramBotToken === undefined) !==
    (result.data.telegramWebhookSecret === undefined)
  ) {
    throw new Error(
      'Invalid Cloud configuration: TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET must be set together',
    );
  }
  // CORS answers with credentials allowed: '*' would let any website call the API as its visitor.
  // Fine on a developer's machine, never in production (the unset default is '*').
  if (result.data.nodeEnv === 'production' && result.data.corsOrigins.includes('*')) {
    throw new Error(
      'Invalid Cloud configuration: CORS_ORIGINS must list the allowed origins in production (not *)',
    );
  }
  const kassaParts = [
    result.data.cloudKassaUrl,
    result.data.cloudKassaToken,
    result.data.cloudKassaOrgId,
  ].filter((v) => v !== undefined).length;
  if (kassaParts !== 0 && kassaParts !== 3) {
    throw new Error(
      'Invalid Cloud configuration: CLOUD_KASSA_URL, CLOUD_KASSA_TOKEN and CLOUD_KASSA_ORG_ID must be set together',
    );
  }
  if (
    result.data.identityCodeChannel === 'test' &&
    result.data.nodeEnv === 'production' &&
    result.data.identityTestCodesAck !== 'staging-only'
  ) {
    throw new Error(
      'Invalid Cloud configuration: IDENTITY_CODE_CHANNEL=test shows sign-in codes to anyone; in production it needs IDENTITY_TEST_CODES_ACK=staging-only',
    );
  }
  if (
    (result.data.platformDatabaseUrl === undefined) !==
    (result.data.platformJwtSecret === undefined)
  ) {
    throw new Error(
      'Invalid Cloud configuration: PLATFORM_DATABASE_URL and PLATFORM_JWT_SECRET must be set together',
    );
  }
  if (
    result.data.platformJwtSecret !== undefined &&
    result.data.platformJwtSecret === result.data.jwtSecret
  ) {
    throw new Error('Invalid Cloud configuration: PLATFORM_JWT_SECRET must differ from JWT_SECRET');
  }
  return result.data;
}

export function isPlatformEnabled(config: CloudConfig): boolean {
  return config.platformDatabaseUrl !== undefined && config.platformJwtSecret !== undefined;
}

export function isTelegramEnabled(config: CloudConfig): boolean {
  return config.telegramBotToken !== undefined && config.telegramWebhookSecret !== undefined;
}
