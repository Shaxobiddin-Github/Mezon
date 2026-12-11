import { LegalDocumentKindSchema, MembershipKindSchema } from '@mezon/contracts';
import { z } from 'zod';
import { defineSetting } from '../settings/registry.js';

const LEGAL_GROUP = 'Huquqiy hujjatlar va rozilik';

const AudienceSchema = z.union([z.literal('all'), MembershipKindSchema]);
const kinds = z.array(LegalDocumentKindSchema).max(20);

/**
 * Which documents a person must accept, by role. `all` applies to everyone; a role adds its own.
 * The default follows the document table of the specification (12.16); it is a starting value,
 * the lawyer's opinion may change it without a release.
 */
export const DEFAULT_REQUIRED_DOCUMENTS = {
  all: ['privacy_policy', 'dispute_rules'],
  customer: ['public_offer'],
  org_owner: ['merchant_agreement', 'risk_fund_rules'],
  org_courier: ['driver_agreement'],
  driver: ['driver_agreement', 'risk_fund_rules'],
  platform_staff: ['staff_rules'],
} satisfies Partial<Record<z.infer<typeof AudienceSchema>, string[]>>;

export const LEGAL_SETTINGS = {
  enabled: defineSetting({
    key: 'legal.consent.enabled',
    group: LEGAL_GROUP,
    title: "Hujjatlarga rozilik so'rash (o'chiq bo'lsa hech narsa so'ralmaydi)",
    schema: z.boolean(),
    // Off until the lawyer's texts are published: nobody is asked to accept a placeholder.
    defaultValue: false,
    scopes: [],
  }),
  requiredDocuments: defineSetting({
    key: 'legal.consent.required_documents',
    group: LEGAL_GROUP,
    title: 'Qaysi rol qaysi hujjatlarga rozi bo\'lishi shart ("all" hammaga tegishli)',
    schema: z.partialRecord(AudienceSchema, kinds),
    defaultValue: DEFAULT_REQUIRED_DOCUMENTS,
    scopes: [],
  }),
  reconsentGraceDays: defineSetting({
    key: 'legal.consent.reconsent_grace_days',
    group: LEGAL_GROUP,
    title: 'Yangi versiyaga rozi bo\'lish uchun muhlat (kun); undan keyin "majburiy" bo\'ladi',
    schema: z.number().int().min(0).max(365),
    defaultValue: 14,
    scopes: [],
  }),
  minNoticeDays: defineSetting({
    key: 'legal.documents.min_notice_days',
    group: LEGAL_GROUP,
    title: "Yangi versiya e'lon qilingandan kuchga kirguncha eng kam muddat (kun)",
    schema: z.number().int().min(0).max(365),
    defaultValue: 0,
    scopes: [],
  }),
} as const;

export type RequiredDocuments = z.infer<typeof LEGAL_SETTINGS.requiredDocuments.schema>;
