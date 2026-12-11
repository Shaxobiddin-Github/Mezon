import { z } from 'zod';
import { AccountPhoneSchema } from './identity.js';
import { ClientPlatformSchema, EpochMsSchema } from './platform-common.js';

/**
 * Deleting one's own account and taking one's own data out (specification 12.15). A request
 * does not erase anything at once: the account keeps working until `executeAfterMs`, and the
 * person can withdraw the request until then. After that the personal data is erased; orders
 * and payment records stay, no longer tied to a name or a number.
 */

/** Why a deletion cannot start yet. Clients show their own text for each code. */
export const AccountDeletionBlockerSchema = z.object({
  /** Stable code, e.g. `organization_owner`, `active_order`, `unpaid_debt`. */
  code: z.string().min(1).max(60),
  /** How many things are in the way, when that helps the person (2 open orders). */
  count: z.number().int().positive().optional(),
});
export type AccountDeletionBlockerDto = z.infer<typeof AccountDeletionBlockerSchema>;

export const AccountDeletionRequestSchema = z.object({
  requestedAtMs: EpochMsSchema,
  /** The moment the data is erased unless the request is withdrawn first. */
  executeAfterMs: EpochMsSchema,
});
export type AccountDeletionRequestDto = z.infer<typeof AccountDeletionRequestSchema>;

/** `GET /account/deletion`: what the "Delete account" screen needs before the person decides. */
export const AccountDeletionStatusResponseSchema = z.object({
  /** The open request, or null when none was made. */
  request: AccountDeletionRequestSchema.nullable(),
  /** Empty when the account may be deleted now. */
  blockers: z.array(AccountDeletionBlockerSchema),
  /** How long a new request would wait before it is carried out. */
  coolingDays: z.number().int().nonnegative(),
});
export type AccountDeletionStatusResponseDto = z.infer<typeof AccountDeletionStatusResponseSchema>;

/** The person types their own number again: deleting must not happen by a stray tap. */
export const RequestAccountDeletionRequestSchema = z.strictObject({
  confirmPhone: AccountPhoneSchema,
  platform: ClientPlatformSchema,
});
export type RequestAccountDeletionRequestDto = z.infer<typeof RequestAccountDeletionRequestSchema>;
