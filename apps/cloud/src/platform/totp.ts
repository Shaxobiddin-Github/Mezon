import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * TOTP (RFC 6238: HMAC-SHA1, 30 second step, 6 digits) for the platform superadmin's second factor.
 * Works with Google Authenticator, Aegis, 1Password and every other standard authenticator app.
 */
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

/** A new 160-bit secret, base32 (what the authenticator app stores). */
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpStepAt(nowMs: number | bigint): bigint {
  return BigInt(nowMs) / 1000n / BigInt(TOTP_STEP_SECONDS);
}

export function totpCodeForStep(secretBase32: string, step: bigint): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(step);
  const mac = createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * Returns the matching time step (current, or one step either side for clock drift), or `null`.
 * The caller must persist the step and refuse any step that is not newer than the last one.
 */
export function verifyTotpCode(
  secretBase32: string,
  code: string,
  nowMs: number | bigint,
): bigint | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = totpStepAt(nowMs);
  const given = Buffer.from(code, 'utf8');
  let matched: bigint | null = null;
  for (const step of [current - 1n, current, current + 1n]) {
    if (step < 0n) continue;
    const expected = Buffer.from(totpCodeForStep(secretBase32, step), 'utf8');
    // No early exit: every candidate is compared in constant time.
    if (timingSafeEqual(expected, given) && matched === null) matched = step;
  }
  return matched;
}

export function totpProvisioningUri(params: {
  readonly secretBase32: string;
  readonly login: string;
  readonly issuer: string;
}): string {
  const label = encodeURIComponent(`${params.issuer}:${params.login}`);
  const issuer = encodeURIComponent(params.issuer);
  return `otpauth://totp/${label}?secret=${params.secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=${String(TOTP_DIGITS)}&period=${String(TOTP_STEP_SECONDS)}`;
}

/**
 * The TOTP secret is stored encrypted (AES-256-GCM) with a key derived from PLATFORM_JWT_SECRET:
 * a copy of the database (a backup file, for example) is not enough to produce valid codes.
 */
function totpKey(platformSecret: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(platformSecret, 'utf8'),
      Buffer.alloc(0),
      'mezon-platform-totp-v1',
      32,
    ),
  );
}

export function encryptTotpSecret(secretBase32: string, platformSecret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', totpKey(platformSecret), iv);
  const data = Buffer.concat([cipher.update(secretBase32, 'utf8'), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${data.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`;
}

export function decryptTotpSecret(envelope: string, platformSecret: string): string {
  const [version, iv, data, tag] = envelope.split('.');
  if (version !== 'v1' || !iv || !data || !tag) throw new Error('Invalid TOTP secret envelope');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    totpKey(platformSecret),
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
