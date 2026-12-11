import { z } from 'zod';
import { EpochMsSchema } from './platform-common.js';

/**
 * Phase 1 driver registration and approval (`/api/v1/driver`, `/api/v1/platform/drivers`).
 * A person applies with personal data and documents, platform staff approve or return the
 * application with a reason. Which documents and fields are required is not part of the
 * contract: the server sends the rules in force, because they are settings. Additive only.
 */

/** How the driver moves. A taxi driver delivers like a car driver until passenger rides open. */
export const DriverTransportSchema = z.enum(['foot', 'bicycle', 'scooter', 'car', 'taxi']);
export type DriverTransport = z.infer<typeof DriverTransportSchema>;

/**
 * `draft` is being filled in; `submitted` waits for staff; `rejected` was returned with a reason
 * and can be corrected and sent again; `approved` may work; `blocked` was stopped by staff.
 */
export const DriverApplicationStatusSchema = z.enum([
  'draft',
  'submitted',
  'approved',
  'rejected',
  'blocked',
]);
export type DriverApplicationStatus = z.infer<typeof DriverApplicationStatusSchema>;

export const DriverDocumentStatusSchema = z.enum(['uploaded', 'accepted', 'rejected']);
export type DriverDocumentStatus = z.infer<typeof DriverDocumentStatusSchema>;

/** Key of a document kind or a reason; the list itself is a setting. */
export const DriverKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

/** Calendar date without a time zone: `2027-03-31`. */
export const CalendarDateSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use YYYY-MM-DD');

const Line = (max: number) => z.string().trim().min(1).max(max);
const PhoneSchema = z.string().regex(/^\+[1-9][0-9]{9,14}$/, 'Use the +998901234567 form');

/** Parts of an application that a setting can make mandatory per transport. */
export const DriverApplicationFieldSchema = z.enum([
  'birthDate',
  'pinfl',
  'address',
  'emergencyContact',
  'taxStatus',
  'tin',
  'licence',
  'vehicle',
  'taxiLicence',
]);
export type DriverApplicationField = z.infer<typeof DriverApplicationFieldSchema>;

export const DriverTaxStatusSchema = z.enum(['self_employed', 'individual_entrepreneur']);

export const DriverApplicationDetailsSchema = z.strictObject({
  address: Line(300).optional(),
  emergencyContact: z.strictObject({ name: Line(100), phone: PhoneSchema }).optional(),
  taxStatus: DriverTaxStatusSchema.optional(),
  /** STIR, 9 digits. */
  tin: z
    .string()
    .regex(/^[0-9]{9}$/)
    .optional(),
  licence: z
    .strictObject({
      number: Line(30),
      categories: z
        .array(z.string().regex(/^[A-Z][A-Z0-9]{0,2}$/))
        .min(1)
        .max(12),
    })
    .optional(),
  vehicle: z
    .strictObject({
      plate: Line(15),
      make: Line(40),
      model: Line(40),
      color: Line(30),
      year: z.number().int().min(1950).max(2100).optional(),
      /** False: the car belongs to someone else and a power of attorney or lease is expected. */
      ownedByDriver: z.boolean(),
    })
    .optional(),
  taxiLicence: z.strictObject({ number: Line(40), area: Line(100) }).optional(),
});
export type DriverApplicationDetailsDto = z.infer<typeof DriverApplicationDetailsSchema>;

export const SaveDriverApplicationRequestSchema = z.strictObject({
  transport: DriverTransportSchema,
  regionId: z.string().uuid().nullable(),
  fullName: Line(120),
  birthDate: CalendarDateSchema.nullable(),
  /** JShShIR, 14 digits. */
  pinfl: z
    .string()
    .regex(/^[0-9]{14}$/)
    .nullable(),
  details: DriverApplicationDetailsSchema,
});
export type SaveDriverApplicationRequestDto = z.infer<typeof SaveDriverApplicationRequestSchema>;

export const UploadDriverDocumentRequestSchema = z.strictObject({
  kind: DriverKeySchema,
  contentType: z
    .string()
    .regex(/^[a-z]+\/[a-z0-9.+-]+$/)
    .max(60),
  /** The file itself, base64. The size limit is a setting and is checked by the server. */
  dataBase64: z.string().min(1),
  documentNumber: Line(40).nullable().optional(),
  issuedOn: CalendarDateSchema.nullable().optional(),
  expiresOn: CalendarDateSchema.nullable().optional(),
});
export type UploadDriverDocumentRequestDto = z.infer<typeof UploadDriverDocumentRequestSchema>;

export const DriverDocumentDtoSchema = z.object({
  id: z.string().uuid(),
  kind: DriverKeySchema,
  status: DriverDocumentStatusSchema,
  documentNumber: z.string().nullable(),
  issuedOn: CalendarDateSchema.nullable(),
  expiresOn: CalendarDateSchema.nullable(),
  /** Past its expiry date today. */
  isExpired: z.boolean(),
  contentType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  rejectReason: z.string().nullable(),
  uploadedAtMs: EpochMsSchema,
  reviewedAtMs: EpochMsSchema.nullable(),
});
export type DriverDocumentDto = z.infer<typeof DriverDocumentDtoSchema>;

export const DriverApplicationDtoSchema = z.object({
  id: z.string().uuid(),
  status: DriverApplicationStatusSchema,
  transport: DriverTransportSchema,
  regionId: z.string().uuid().nullable(),
  fullName: z.string(),
  birthDate: CalendarDateSchema.nullable(),
  pinfl: z.string().nullable(),
  details: DriverApplicationDetailsSchema,
  /** Why it was returned or blocked; null otherwise. */
  reasonCode: z.string().nullable(),
  reasonText: z.string().nullable(),
  submitCount: z.number().int().nonnegative(),
  submittedAtMs: EpochMsSchema.nullable(),
  decidedAtMs: EpochMsSchema.nullable(),
  createdAtMs: EpochMsSchema,
  updatedAtMs: EpochMsSchema,
});
export type DriverApplicationDto = z.infer<typeof DriverApplicationDtoSchema>;

export const DriverDocumentKindDtoSchema = z.object({
  key: DriverKeySchema,
  title: z.string(),
  /** An expiry date must be given with the file. */
  expires: z.boolean(),
});
export type DriverDocumentKindDto = z.infer<typeof DriverDocumentKindDtoSchema>;

export const DriverReasonDtoSchema = z.object({ code: DriverKeySchema, title: z.string() });
export type DriverReasonDto = z.infer<typeof DriverReasonDtoSchema>;

/** The registration rules in force for a region: everything in it is a setting. */
export const DriverRegistrationRulesDtoSchema = z.object({
  enabled: z.boolean(),
  transports: z.array(DriverTransportSchema),
  documentKinds: z.array(DriverDocumentKindDtoSchema),
  requiredDocuments: z.record(z.string(), z.array(DriverKeySchema)),
  requiredFields: z.record(z.string(), z.array(DriverApplicationFieldSchema)),
  minAgeYears: z.number().int(),
  maxFileBytes: z.number().int(),
  allowedContentTypes: z.array(z.string()),
});
export type DriverRegistrationRulesDto = z.infer<typeof DriverRegistrationRulesDtoSchema>;

/** What still stops an application from being sent, or a driver from working. */
export const DriverApplicationProblemSchema = z.object({
  code: z.enum([
    'FIELD_MISSING',
    'DOCUMENT_MISSING',
    'DOCUMENT_EXPIRED',
    'DOCUMENT_REJECTED',
    'DOCUMENT_EXPIRY_MISSING',
    'TOO_YOUNG',
    'TRANSPORT_NOT_OPEN',
  ]),
  /** Field name or document kind the problem is about. */
  subject: z.string().nullable(),
});
export type DriverApplicationProblemDto = z.infer<typeof DriverApplicationProblemSchema>;

export const DriverApplicationEventDtoSchema = z.object({
  action: z.string(),
  fromStatus: DriverApplicationStatusSchema.nullable(),
  toStatus: DriverApplicationStatusSchema.nullable(),
  reasonCode: z.string().nullable(),
  reasonText: z.string().nullable(),
  /** `driver` or `staff`; the staff member's name is shown only to staff. */
  actorKind: z.enum(['driver', 'staff']),
  atMs: EpochMsSchema,
});
export type DriverApplicationEventDto = z.infer<typeof DriverApplicationEventDtoSchema>;

export const DriverApplicationResponseSchema = z.object({
  application: DriverApplicationDtoSchema.nullable(),
  documents: z.array(DriverDocumentDtoSchema),
  /** Empty when the application can be sent (or, once approved, when the driver may work). */
  problems: z.array(DriverApplicationProblemSchema),
  /** Approved, not blocked and no required document expired or rejected. */
  mayWork: z.boolean(),
  history: z.array(DriverApplicationEventDtoSchema),
});
export type DriverApplicationResponseDto = z.infer<typeof DriverApplicationResponseSchema>;

// ---- platform staff side ----

export const DriverDecisionRequestSchema = z.strictObject({
  reasonCode: DriverKeySchema,
  reasonText: z.string().trim().max(500).optional(),
});
export type DriverDecisionRequestDto = z.infer<typeof DriverDecisionRequestSchema>;

export const DriverApproveRequestSchema = z.strictObject({
  note: z.string().trim().max(500).optional(),
});

export const DriverDocumentReviewRequestSchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('accept') }),
  z.strictObject({ decision: z.literal('reject'), reason: Line(300) }),
]);
export type DriverDocumentReviewRequestDto = z.infer<typeof DriverDocumentReviewRequestSchema>;

export const DriverReviewListItemSchema = z.object({
  id: z.string().uuid(),
  accountId: z.string().uuid(),
  phone: z.string(),
  status: DriverApplicationStatusSchema,
  transport: DriverTransportSchema,
  regionId: z.string().uuid().nullable(),
  fullName: z.string(),
  submittedAtMs: EpochMsSchema.nullable(),
  decidedAtMs: EpochMsSchema.nullable(),
  /** Documents nobody has looked at yet. */
  pendingDocuments: z.number().int().nonnegative(),
  updatedAtMs: EpochMsSchema,
});
export type DriverReviewListItemDto = z.infer<typeof DriverReviewListItemSchema>;

export const DriverReviewListResponseSchema = z.object({
  applications: z.array(DriverReviewListItemSchema),
  /** Pass as `beforeMs` to read the next page; null on the last page. */
  nextBeforeMs: EpochMsSchema.nullable(),
});

export const DriverReviewDetailResponseSchema = z.object({
  application: DriverApplicationDtoSchema.extend({
    accountId: z.string().uuid(),
    phone: z.string(),
    decidedBy: z.string().nullable(),
  }),
  documents: z.array(DriverDocumentDtoSchema.extend({ reviewedBy: z.string().nullable() })),
  problems: z.array(DriverApplicationProblemSchema),
  mayWork: z.boolean(),
  history: z.array(DriverApplicationEventDtoSchema.extend({ actorName: z.string() })),
  rejectReasons: z.array(DriverReasonDtoSchema),
  blockReasons: z.array(DriverReasonDtoSchema),
});
export type DriverReviewDetailResponseDto = z.infer<typeof DriverReviewDetailResponseSchema>;
