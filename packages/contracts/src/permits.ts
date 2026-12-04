import { z } from 'zod';

/** Stage 8: the merchant's trade permits (alcohol, tobacco, pharmacy …). */

export const LicenceKindSchema = z.string().regex(/^[a-z0-9_]{1,40}$/, 'a-z, 0-9, _');

export const TradePermitSchema = z.object({
  id: z.string(),
  kind: z.string(),
  number: z.string(),
  issuedBy: z.string().nullable(),
  storeId: z.string().nullable(),
  validFromMs: z.string(),
  validUntilMs: z.string().nullable(),
  note: z.string().nullable(),
  isRevoked: z.boolean(),
  /** in_force, expiring (within the warning days), expired, not_started or revoked. */
  state: z.enum(['in_force', 'expiring', 'expired', 'not_started', 'revoked']),
});
export type TradePermitDto = z.infer<typeof TradePermitSchema>;

export const SaveTradePermitRequestSchema = z.strictObject({
  id: z.string().uuid().optional(),
  kind: LicenceKindSchema,
  number: z.string().trim().min(1).max(80),
  issuedBy: z.string().trim().max(120).optional(),
  storeId: z.string().uuid().nullable().optional(),
  validFromMs: z.string().regex(/^\d{1,16}$/),
  validUntilMs: z
    .string()
    .regex(/^\d{1,16}$/)
    .nullable(),
  note: z.string().trim().max(300).optional(),
  isRevoked: z.boolean().default(false),
});
export type SaveTradePermitRequestDto = z.input<typeof SaveTradePermitRequestSchema>;

export const TradePermitsResponseSchema = z.object({
  permits: z.array(TradePermitSchema),
  /** Licence kinds the platform lets this merchant sell online / deliver (region rules). */
  onlineKinds: z.array(z.string()),
  deliveryKinds: z.array(z.string()),
  /** Online sale of a licensed kind needs a permit in force. */
  permitRequired: z.boolean(),
  warnDays: z.number().int(),
  /** Licence kinds named on the merchant's products, with how many products and whether each is
   *  sellable online right now. */
  productKinds: z.array(
    z.object({ kind: z.string(), products: z.number().int(), sellableOnline: z.boolean() }),
  ),
});
export type TradePermitsResponseDto = z.infer<typeof TradePermitsResponseSchema>;
