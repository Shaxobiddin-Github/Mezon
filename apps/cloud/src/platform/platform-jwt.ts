import { type UuidV7, parseUuidV7 } from '@mezon/domain';
import { SignJWT, jwtVerify } from 'jose';

export interface PlatformJwtPayload {
  /** Platform admin id. */
  readonly sub: UuidV7;
  /** Session id: every request re-checks that the session is still alive. */
  readonly sid: UuidV7;
  readonly login: string;
  readonly name: string;
}

export const PLATFORM_JWT_AUDIENCE = 'mezon-platform';
export const PLATFORM_ACCESS_TOKEN_TTL = '10m';

/**
 * Access tokens of platform superadmins. A separate secret AND a separate audience: a cabinet
 * (`mezon-apps`) token is never valid here, and a platform token is never valid in the cabinet.
 */
export class PlatformJwtService {
  private readonly secretKey: Uint8Array;

  constructor(secret: string) {
    this.secretKey = new TextEncoder().encode(secret);
  }

  async signAccessToken(payload: PlatformJwtPayload): Promise<string> {
    return new SignJWT({ sid: payload.sid, login: payload.login, name: payload.name })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(payload.sub)
      .setIssuer('mezon-cloud')
      .setAudience(PLATFORM_JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(PLATFORM_ACCESS_TOKEN_TTL)
      .sign(this.secretKey);
  }

  async verifyAccessToken(token: string): Promise<PlatformJwtPayload> {
    const { payload } = await jwtVerify(token, this.secretKey, {
      issuer: 'mezon-cloud',
      audience: PLATFORM_JWT_AUDIENCE,
      algorithms: ['HS256'],
    });
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.login !== 'string' ||
      typeof payload.name !== 'string'
    ) {
      throw new Error('Invalid platform JWT claims');
    }
    return {
      sub: parseUuidV7(payload.sub),
      sid: parseUuidV7(payload.sid),
      login: payload.login,
      name: payload.name,
    };
  }
}
