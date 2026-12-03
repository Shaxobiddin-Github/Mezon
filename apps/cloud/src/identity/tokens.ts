import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { type UuidV7, parseUuidV7 } from '@mezon/domain';
import { SignJWT, jwtVerify } from 'jose';

export interface AccountTokenClaims {
  readonly accountId: UuidV7;
  readonly sessionId: UuidV7;
}

const ISSUER = 'mezon-cloud';
/** Different from the cabinet audience (`mezon-apps`): one kind of token never passes as the other. */
const AUDIENCE = 'guzar-accounts';

function deriveKey(secret: string, label: string): Buffer {
  return createHmac('sha256', secret).update(label).digest();
}

/** Access tokens, code hashes and refresh secrets of the unified account. */
export class AccountTokenService {
  private readonly jwtKey: Uint8Array;
  private readonly codeKey: Buffer;

  constructor(masterSecret: string) {
    this.jwtKey = deriveKey(masterSecret, 'guzar-account-jwt-v1');
    this.codeKey = deriveKey(masterSecret, 'guzar-account-code-v1');
  }

  async signAccessToken(claims: AccountTokenClaims, nowMs: number, ttlSec: number) {
    const expiresAtMs = nowMs + ttlSec * 1000;
    const token = await new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.accountId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(Math.floor(nowMs / 1000))
      .setExpirationTime(Math.floor(expiresAtMs / 1000))
      .sign(this.jwtKey);
    return { token, expiresAtMs };
  }

  async verifyAccessToken(token: string, nowMs: number): Promise<AccountTokenClaims> {
    const { payload } = await jwtVerify(token, this.jwtKey, {
      issuer: ISSUER,
      audience: AUDIENCE,
      currentDate: new Date(nowMs),
    });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      throw new Error('Invalid account token claims');
    }
    return { accountId: parseUuidV7(payload.sub), sessionId: parseUuidV7(payload.sid) };
  }

  generateCode(length: number): string {
    let code = '';
    for (let i = 0; i < length; i += 1) {
      code += String(randomInt(10));
    }
    return code;
  }

  /** Keyed and bound to its challenge: a database leak alone does not reveal working codes. */
  hashCode(challengeId: string, code: string): string {
    return createHmac('sha256', this.codeKey).update(`${challengeId}:${code}`).digest('hex');
  }

  codeMatches(challengeId: string, code: string, expectedHash: string): boolean {
    const actual = Buffer.from(this.hashCode(challengeId, code), 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  generateRefreshToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
