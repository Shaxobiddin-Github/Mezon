import { z } from 'zod';
import { MembershipKindSchema } from './identity.js';
import { EpochMsSchema, PlatformLocaleSchema } from './platform-common.js';

/**
 * Legal documents and the consent registry (phase 0). Every document (public offer, privacy
 * policy, merchant and driver agreements, ...) is versioned; the platform records which account
 * accepted which version and when, and asks again when a new version changes the meaning.
 * Which documents a role must accept is a server setting, not part of the wire format.
 */

/** Free key, so a new document needs no release: `public_offer`, `privacy_policy`, ... */
export const LegalDocumentKindSchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

/** Who is asking: `all` documents everyone accepts, plus the ones of one role. */
export const LegalAudienceSchema = z.union([z.literal('all'), MembershipKindSchema]);
export type LegalAudience = z.infer<typeof LegalAudienceSchema>;

export const LegalDocumentSummarySchema = z.object({
  /** What the client sends back to say "accepted". */
  versionId: z.string().uuid(),
  kind: LegalDocumentKindSchema,
  version: z.number().int().positive(),
  title: z.string(),
  /** Language of `title` (and of the body): the asked one, or `uz-Latn` when it has no text. */
  locale: PlatformLocaleSchema,
  effectiveFromMs: EpochMsSchema,
  /** SHA-256 of the text, the same value the consent row keeps. */
  contentHash: z.string(),
});
export type LegalDocumentSummaryDto = z.infer<typeof LegalDocumentSummarySchema>;

/** `GET /api/v1/legal/documents`: the versions in force, no sign-in needed. */
export const LegalDocumentsResponseSchema = z.object({
  /** False while the consent mechanism is switched off; `documents` is then empty. */
  enabled: z.boolean(),
  documents: z.array(LegalDocumentSummarySchema),
  serverTimeMs: EpochMsSchema,
});
export type LegalDocumentsResponseDto = z.infer<typeof LegalDocumentsResponseSchema>;

/** `GET /api/v1/legal/documents/:kind`: one document with its text (Markdown). */
export const LegalDocumentResponseSchema = LegalDocumentSummarySchema.extend({
  body: z.string(),
  /** What changed since the previous version, when the author wrote it down. */
  changeSummary: z.string().nullable(),
});
export type LegalDocumentResponseDto = z.infer<typeof LegalDocumentResponseSchema>;

export const LegalConsentItemSchema = LegalDocumentSummarySchema.extend({
  accepted: z.boolean(),
  /** The newest version of this document the account accepted, if any. */
  acceptedVersion: z.number().int().positive().nullable(),
  acceptedAtMs: EpochMsSchema.nullable(),
  /** Until this moment the person may go on without accepting (grace after a new version). */
  dueAtMs: EpochMsSchema,
  /** True when it is not accepted and the grace period is over. */
  blocking: z.boolean(),
});
export type LegalConsentItemDto = z.infer<typeof LegalConsentItemSchema>;

/** `GET` and `POST /api/v1/legal/consents`: what this account must accept and what it has. */
export const LegalConsentStatusResponseSchema = z.object({
  enabled: z.boolean(),
  /** At least one document is waiting for acceptance: show the consent screen. */
  consentRequired: z.boolean(),
  /** At least one of them is past its grace period: do not let the person continue. */
  blocking: z.boolean(),
  documents: z.array(LegalConsentItemSchema),
});
export type LegalConsentStatusResponseDto = z.infer<typeof LegalConsentStatusResponseSchema>;

const AcceptedVersionIdsSchema = z.array(z.string().uuid()).max(20);

export const AcceptLegalDocumentsRequestSchema = z.strictObject({
  versionIds: AcceptedVersionIdsSchema.min(1),
});
export type AcceptLegalDocumentsRequestDto = z.infer<typeof AcceptLegalDocumentsRequestSchema>;

/** Sent with "verify login code": the versions the person ticked on the sign-in screen. */
export const SignInAcceptedLegalVersionIdsSchema = AcceptedVersionIdsSchema;

export const LegalErrorCodeSchema = z.enum([
  'LEGAL_DOCUMENT_NOT_FOUND',
  'LEGAL_VERSION_UNKNOWN',
  /** A module refuses to go on until the documents are accepted. */
  'LEGAL_CONSENT_REQUIRED',
]);
export type LegalErrorCode = z.infer<typeof LegalErrorCodeSchema>;
