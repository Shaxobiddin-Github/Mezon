import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgInt, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Phase 1 driver registration and approval (`LOCAL`, no tenant). A driver is a person, not an
 * organization, so the rows are isolated by account like the identity tables: `mezon_app` sees
 * them only inside `withPgAccountContext`. Platform staff review them through the separate
 * `mezon_platform` role. Both sets of policies are added by hand in the migration.
 *
 * One application per account. Which fields and documents are required is a setting, so the
 * table keeps only what every application has and puts the rest into `details_json`.
 */
export const driverApplications = cloudSchemaRegistry.defineTable(
  { name: 'driver_applications', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    /** The account's phone when the application was last saved: staff search by it. */
    phone: text('phone').notNull(),
    status: text('status').notNull().default('draft'),
    transport: text('transport').notNull(),
    regionId: pgUuidV7('region_id'),
    fullName: text('full_name').notNull(),
    /** `YYYY-MM-DD`. */
    birthDate: text('birth_date'),
    /** JShShIR, 14 digits. */
    pinfl: text('pinfl'),
    /** JSON in the shape of the contract's DriverApplicationDetails. */
    detailsJson: text('details_json').notNull().default('{}'),
    submitCount: pgInt('submit_count').notNull().default(0),
    submittedAtMs: pgBigint('submitted_at_ms'),
    decidedAtMs: pgBigint('decided_at_ms'),
    /** Name of the staff member who made the last decision. */
    decidedBy: text('decided_by'),
    /** Why the application was returned or the driver blocked. */
    reasonCode: text('reason_code'),
    reasonText: text('reason_text'),
  }),
  (self) => [
    uniqueIndex('uidx_driver_applications_account').on(self.accountId),
    index('idx_driver_applications_status').on(self.status, self.updatedAtMs),
    index('idx_driver_applications_pinfl').on(self.pinfl),
    check(
      'chk_driver_applications_status',
      sql`${self.status} IN ('draft', 'submitted', 'approved', 'rejected', 'blocked')`,
    ),
    check(
      'chk_driver_applications_transport',
      sql`${self.transport} IN ('foot', 'bicycle', 'scooter', 'car', 'taxi')`,
    ),
    check(
      'chk_driver_applications_pinfl',
      sql`${self.pinfl} IS NULL OR ${self.pinfl} ~ '^[0-9]{14}$'`,
    ),
    check('chk_driver_applications_name', sql`length(trim(${self.fullName})) BETWEEN 1 AND 120`),
  ],
);

/**
 * One uploaded document. A new upload of the same kind supersedes the previous row instead of
 * replacing it, so what staff looked at stays on record.
 */
export const driverDocuments = cloudSchemaRegistry.defineTable(
  { name: 'driver_documents', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    applicationId: pgUuidV7('application_id').notNull(),
    accountId: pgUuidV7('account_id').notNull(),
    /** Key from the `drivers.documents.kinds` setting. */
    kind: text('kind').notNull(),
    status: text('status').notNull().default('uploaded'),
    documentNumber: text('document_number'),
    /** `YYYY-MM-DD`. */
    issuedOn: text('issued_on'),
    /** `YYYY-MM-DD`; the document counts as expired after this day. */
    expiresOn: text('expires_on'),
    contentType: text('content_type').notNull(),
    sizeBytes: pgInt('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    reviewedAtMs: pgBigint('reviewed_at_ms'),
    reviewedBy: text('reviewed_by'),
    rejectReason: text('reject_reason'),
    supersededAtMs: pgBigint('superseded_at_ms'),
  }),
  (self) => [
    uniqueIndex('uidx_driver_documents_current')
      .on(self.applicationId, self.kind)
      .where(sql`${self.supersededAtMs} IS NULL`),
    index('idx_driver_documents_account').on(self.accountId),
    check(
      'chk_driver_documents_status',
      sql`${self.status} IN ('uploaded', 'accepted', 'rejected')`,
    ),
    check('chk_driver_documents_kind', sql`${self.kind} ~ '^[a-z][a-z0-9_]{1,39}$'`),
  ],
);

/**
 * The file of a document, encrypted by the API before it reaches the database (the key lives in
 * the server environment). Kept apart from `driver_documents` so that listing documents never
 * loads the files. The row id is the document id.
 */
export const driverDocumentFiles = cloudSchemaRegistry.defineTable(
  { name: 'driver_document_files', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    contentSealed: text('content_sealed').notNull(),
  }),
  () => [],
);

/** Append-only history of an application: who did what, when and why. */
export const driverApplicationEvents = cloudSchemaRegistry.defineTable(
  { name: 'driver_application_events', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    applicationId: pgUuidV7('application_id').notNull(),
    accountId: pgUuidV7('account_id').notNull(),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    actorKind: text('actor_kind').notNull(),
    actorId: text('actor_id').notNull(),
    actorName: text('actor_name').notNull(),
    reasonCode: text('reason_code'),
    reasonText: text('reason_text'),
    /** Set when the event is about one document. */
    documentId: pgUuidV7('document_id'),
  }),
  (self) => [
    index('idx_driver_application_events_application').on(self.applicationId, self.createdAtMs),
    check('chk_driver_application_events_actor', sql`${self.actorKind} IN ('driver', 'staff')`),
  ],
);
