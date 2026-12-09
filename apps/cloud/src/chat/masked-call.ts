import type { ChatPartyKind } from '@mezon/db-cloud';
import type { UnixMs, UuidV7 } from '@mezon/domain';

export interface CallParty {
  readonly kind: ChatPartyKind;
  readonly id: string | null;
}

export interface MaskedCallRequest {
  readonly organizationId: UuidV7;
  readonly orderId: string;
  readonly callerPhone: string;
  readonly calleePhone: string;
  /** How long the masked number must keep connecting the two sides. */
  readonly ttlSec: number;
}

export interface MaskedCallSession {
  /** The number the caller dials; the callee's real number never leaves the server. */
  readonly maskedNumber: string;
  readonly expiresAtMs: UnixMs;
}

/**
 * The slot a telephony provider plugs into. No provider is connected yet: the service answers
 * `CALL_NOT_AVAILABLE` until one is registered under the key named by `calls.masked.provider`.
 */
export interface MaskedCallProvider {
  /** The key the setting names, `[a-z][a-z0-9_]*`. */
  readonly key: string;
  connect(request: MaskedCallRequest): Promise<MaskedCallSession>;
}

/**
 * Finds the real phone of a participant. Courier and merchant numbers live outside the order,
 * so the caller of the service supplies the lookup; null means "no number known".
 */
export type PartyPhoneLookup = (organizationId: UuidV7, party: CallParty) => Promise<string | null>;
