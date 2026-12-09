import { sql } from 'drizzle-orm';
import { boolean, check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgInt, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Legal documents (public offer, privacy policy, merchant and driver agreements, ...), one row
 * per version of one document kind. A version starts as a draft that may be edited; once it is
 * published its text is frozen (a trigger added by hand in the migration refuses any change),
 * because people's consents point at exactly that text. A wrong publication is withdrawn, never
 * edited. `kind` is a free key, so the platform adds a new document without a release.
 */
export const legalDocumentVersions = cloudSchemaRegistry.defineTable(
  { name: 'legal_document_versions', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    kind: text('kind').notNull(),
    /** 1, 2, 3, ... inside one kind. */
    version: pgInt('version').notNull(),
    status: text('status').notNull().default('draft'),
    /** JSON object: {"uz-Latn": "...", "uz-Cyrl": "...", "ru": "..."}; `uz-Latn` is mandatory. */
    titleJson: text('title_json').notNull(),
    /** Same shape as the title; the text itself (Markdown). */
    bodyJson: text('body_json').notNull(),
    /** Optional "what changed" note in the same shape, shown when consent is asked again. */
    changeSummaryJson: text('change_summary_json'),
    /** SHA-256 of the title and body: proves later which text a consent was given to. */
    contentHash: text('content_hash').notNull(),
    /** False for an edit that does not change the meaning: earlier consents stay valid. */
    requiresReconsent: boolean('requires_reconsent').notNull().default(true),
    effectiveFromMs: pgBigint('effective_from_ms'),
    createdBy: text('created_by').notNull(),
    createdByName: text('created_by_name').notNull(),
    publishedAtMs: pgBigint('published_at_ms'),
    publishedBy: text('published_by'),
    publishedByName: text('published_by_name'),
    withdrawnAtMs: pgBigint('withdrawn_at_ms'),
    withdrawnBy: text('withdrawn_by'),
  }),
  (self) => [
    uniqueIndex('uidx_legal_document_versions_kind_version').on(self.kind, self.version),
    // One draft per kind at a time: the next version is being prepared, or it is not.
    uniqueIndex('uidx_legal_document_versions_draft')
      .on(self.kind)
      .where(sql`${self.status} = 'draft'`),
    index('idx_legal_document_versions_effective').on(self.kind, self.effectiveFromMs),
    check('chk_legal_document_versions_kind', sql`${self.kind} ~ '^[a-z][a-z0-9_]{1,39}$'`),
    check('chk_legal_document_versions_version', sql`${self.version} >= 1`),
    check(
      'chk_legal_document_versions_status',
      sql`${self.status} IN ('draft', 'published', 'withdrawn')`,
    ),
    check(
      'chk_legal_document_versions_published',
      sql`(${self.status} = 'draft') = (${self.publishedAtMs} IS NULL) AND (${self.status} = 'draft') = (${self.effectiveFromMs} IS NULL)`,
    ),
    check(
      'chk_legal_document_versions_withdrawn',
      sql`(${self.status} = 'withdrawn') = (${self.withdrawnAtMs} IS NOT NULL)`,
    ),
  ],
);

/**
 * Consent registry: which account accepted which version of which document, when and from
 * where. Append-only for the runtime role (no UPDATE, no DELETE grant) and visible to it only
 * inside the account's own context, like the other account tables. `kind`, `version` and
 * `content_hash` are copied from the version row so one consent row is complete evidence.
 */
export const legalConsents = cloudSchemaRegistry.defineTable(
  { name: 'legal_consents', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    accountId: pgUuidV7('account_id').notNull(),
    documentVersionId: pgUuidV7('document_version_id').notNull(),
    kind: text('kind').notNull(),
    version: pgInt('version').notNull(),
    contentHash: text('content_hash').notNull(),
    acceptedAtMs: pgBigint('accepted_at_ms').notNull(),
    /** Language the text was shown in. */
    locale: text('locale').notNull(),
    /** `sign_in` (ticked on the sign-in screen) or `prompt` (asked later, e.g. a new version). */
    context: text('context').notNull(),
    platform: text('platform'),
    sessionId: pgUuidV7('session_id'),
    ip: text('ip').notNull(),
    userAgent: text('user_agent').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_legal_consents_account_version').on(self.accountId, self.documentVersionId),
    index('idx_legal_consents_account_kind').on(self.accountId, self.kind),
    index('idx_legal_consents_version').on(self.documentVersionId),
    check('chk_legal_consents_context', sql`${self.context} IN ('sign_in', 'prompt')`),
    check('chk_legal_consents_locale', sql`${self.locale} IN ('uz-Latn', 'uz-Cyrl', 'ru')`),
  ],
);
