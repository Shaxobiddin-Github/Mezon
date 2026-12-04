import { z } from 'zod';

/** Stage 9: online B2B (wholesale buyers over kassa customers). Money in tiyin as strings. */

export const B2bBuyerSchema = z.object({
  id: z.string(),
  customerId: z.string(),
  customerName: z.string(),
  customerPhone: z.string().nullable(),
  companyName: z.string(),
  tin: z.string().nullable(),
  discountBp: z.number().int(),
  creditAllowed: z.boolean(),
  isActive: z.boolean(),
  note: z.string().nullable(),
  creditLimit: z.string().nullable(),
  debt: z.string(),
  overdue: z.string(),
  openOrders: z.string(),
  creditLeft: z.string(),
});
export type B2bBuyerDto = z.infer<typeof B2bBuyerSchema>;

export const B2bBuyersResponseSchema = z.object({ buyers: z.array(B2bBuyerSchema) });
export type B2bBuyersResponseDto = z.infer<typeof B2bBuyersResponseSchema>;

export const SaveB2bBuyerRequestSchema = z.strictObject({
  id: z.string().uuid().optional(),
  customerId: z.string().uuid(),
  companyName: z.string().trim().min(1).max(120),
  tin: z
    .string()
    .trim()
    .regex(/^\d{9,14}$/, 'Digits only')
    .optional(),
  discountBp: z.number().int().min(0).max(9000),
  creditAllowed: z.boolean(),
  isActive: z.boolean(),
  note: z.string().trim().max(300).optional(),
  /** Make a new personal link (the old one stops working). Always true for a new buyer. */
  newLink: z.boolean().optional(),
});
export type SaveB2bBuyerRequestDto = z.input<typeof SaveB2bBuyerRequestSchema>;

export const SaveB2bBuyerResponseSchema = z.object({
  buyer: B2bBuyerSchema,
  /** The buyer's shop link `/s/<slug>?b2b=<token>`, only right after a new link was made. */
  link: z.string().nullable(),
});
export type SaveB2bBuyerResponseDto = z.infer<typeof SaveB2bBuyerResponseSchema>;

export const B2bCustomersResponseSchema = z.object({
  customers: z.array(
    z.object({
      id: z.string(),
      fullName: z.string(),
      phone: z.string().nullable(),
      creditLimit: z.string().nullable(),
    }),
  ),
});
export type B2bCustomersResponseDto = z.infer<typeof B2bCustomersResponseSchema>;
