import {
  type DriverApplicationField,
  DriverApplicationFieldSchema,
  DriverKeySchema,
  type DriverRegistrationRulesDto,
  type DriverTransport,
  DriverTransportSchema,
} from '@mezon/contracts';
import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = "Haydovchilar: ro'yxatdan o'tish va tasdiqlash";

const TRANSPORTS = DriverTransportSchema.options;

const DocumentKindSchema = z.strictObject({
  key: DriverKeySchema,
  title: z.string().trim().min(1).max(120),
  /** The driver must give an expiry date with the file. */
  expires: z.boolean(),
});

const ReasonSchema = z.strictObject({
  code: DriverKeySchema,
  title: z.string().trim().min(1).max(160),
});

const perTransport = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    foot: z.array(item).max(40),
    bicycle: z.array(item).max(40),
    scooter: z.array(item).max(40),
    car: z.array(item).max(40),
    taxi: z.array(item).max(40),
  });

const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) =>
  new Set(items.map(key)).size === items.length;

const PERSON_DOCUMENTS = ['identity_document', 'selfie_with_document', 'self_employment'];
const CAR_DOCUMENTS = [
  ...PERSON_DOCUMENTS,
  'driving_licence',
  'vehicle_registration',
  'insurance_policy',
  'vehicle_photo_front',
  'vehicle_photo_back',
  'vehicle_photo_left',
  'vehicle_photo_right',
];

const PERSON_FIELDS: DriverApplicationField[] = [
  'birthDate',
  'pinfl',
  'address',
  'emergencyContact',
  'taxStatus',
];
const personFieldsAnd = (...extra: DriverApplicationField[]): DriverApplicationField[] => [
  ...PERSON_FIELDS,
  ...extra,
];

/**
 * Driver registration and approval rules. The defaults follow the specification (11.2), but
 * none of them is a decision: the lawyer's answers and the first weeks of work will change
 * them, so each one is a setting, and most can differ per region.
 */
export const DRIVER_SETTINGS = {
  registrationEnabled: defineSetting({
    key: 'drivers.registration.enabled',
    group: GROUP,
    title: 'Haydovchilar ariza topshira oladi',
    schema: z.boolean(),
    // Off until the platform decides to open registration in a region.
    defaultValue: false,
    scopes: ['region'],
  }),
  transports: defineSetting({
    key: 'drivers.registration.transports',
    group: GROUP,
    title: 'Ariza qabul qilinadigan transport turlari',
    schema: z
      .array(DriverTransportSchema)
      .max(TRANSPORTS.length)
      .refine((v) => uniqueBy(v, (t) => t), 'Takrorlangan transport turi'),
    defaultValue: [...TRANSPORTS],
    scopes: ['region'],
  }),
  minAgeYears: defineSetting({
    key: 'drivers.registration.min_age_years',
    group: GROUP,
    title: 'Haydovchining eng kichik yoshi',
    schema: z.number().int().min(14).max(70),
    defaultValue: 18,
    scopes: ['region'],
  }),
  requiredFields: defineSetting({
    key: 'drivers.registration.required_fields',
    group: GROUP,
    title: "Arizada majburiy ma'lumotlar (transport turi bo'yicha)",
    schema: perTransport(DriverApplicationFieldSchema),
    defaultValue: {
      foot: [...PERSON_FIELDS],
      bicycle: [...PERSON_FIELDS],
      scooter: [...PERSON_FIELDS],
      car: personFieldsAnd('licence', 'vehicle'),
      taxi: personFieldsAnd('licence', 'vehicle', 'taxiLicence'),
    },
    scopes: ['region'],
  }),
  documentKinds: defineSetting({
    key: 'drivers.documents.kinds',
    group: GROUP,
    title: "Hujjat turlari ro'yxati",
    schema: z
      .array(DocumentKindSchema)
      .min(1)
      .max(60)
      .refine((v) => uniqueBy(v, (k) => k.key), 'Takrorlangan hujjat kaliti'),
    defaultValue: [
      { key: 'identity_document', title: 'Pasport yoki ID-karta', expires: true },
      { key: 'selfie_with_document', title: 'Hujjat bilan tushgan rasm', expires: false },
      {
        key: 'self_employment',
        title: "O'zini o'zi band qilgan shaxs yoki YaTT guvohnomasi",
        expires: false,
      },
      { key: 'driving_licence', title: 'Haydovchilik guvohnomasi', expires: true },
      { key: 'vehicle_registration', title: 'Mashina texpasporti', expires: false },
      { key: 'insurance_policy', title: "Majburiy sug'urta polisi", expires: true },
      { key: 'technical_inspection', title: "Texnik ko'rik", expires: true },
      { key: 'vehicle_photo_front', title: 'Mashina rasmi: old tomon', expires: false },
      { key: 'vehicle_photo_back', title: 'Mashina rasmi: orqa tomon', expires: false },
      { key: 'vehicle_photo_left', title: 'Mashina rasmi: chap tomon', expires: false },
      { key: 'vehicle_photo_right', title: "Mashina rasmi: o'ng tomon", expires: false },
      {
        key: 'vehicle_power_of_attorney',
        title: 'Ishonchnoma yoki ijara shartnomasi',
        expires: true,
      },
      { key: 'taxi_licence', title: 'Taksi litsenziyasi va kartochkasi', expires: true },
      { key: 'medical_certificate', title: "Tibbiy ma'lumotnoma", expires: true },
      {
        key: 'criminal_record_certificate',
        title: "Sudlanganlik haqida ma'lumotnoma",
        expires: false,
      },
      { key: 'thermal_bag_photo', title: 'Issiq sumka rasmi', expires: false },
    ],
    scopes: [],
  }),
  requiredDocuments: defineSetting({
    key: 'drivers.documents.required',
    group: GROUP,
    title: "Majburiy hujjatlar (transport turi bo'yicha)",
    schema: perTransport(DriverKeySchema),
    defaultValue: {
      foot: [...PERSON_DOCUMENTS],
      bicycle: [...PERSON_DOCUMENTS],
      scooter: [...PERSON_DOCUMENTS],
      car: [...CAR_DOCUMENTS],
      taxi: [...CAR_DOCUMENTS, 'taxi_licence'],
    },
    scopes: ['region'],
  }),
  maxFileBytes: defineSetting({
    key: 'drivers.documents.max_file_bytes',
    group: GROUP,
    title: 'Bitta hujjat faylining eng katta hajmi (bayt)',
    schema: z
      .number()
      .int()
      .min(100 * 1024)
      .max(8 * 1024 * 1024),
    defaultValue: 5 * 1024 * 1024,
    scopes: [],
  }),
  allowedContentTypes: defineSetting({
    key: 'drivers.documents.allowed_content_types',
    group: GROUP,
    title: 'Ruxsat etilgan fayl turlari',
    schema: z
      .array(z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']))
      .min(1)
      .max(4),
    defaultValue: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    scopes: [],
  }),
  maxSubmits: defineSetting({
    key: 'drivers.registration.max_submits',
    group: GROUP,
    title: 'Arizani necha marta yuborish mumkin (rad etilgandan keyin qayta yuborish bilan)',
    schema: z.number().int().min(1).max(100),
    defaultValue: 5,
    scopes: ['region'],
  }),
  requireDocumentsAccepted: defineSetting({
    key: 'drivers.approval.require_documents_accepted',
    group: GROUP,
    title: "Tasdiqlashdan oldin har bir majburiy hujjat qabul qilingan bo'lishi shart",
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region'],
  }),
  uniquePinfl: defineSetting({
    key: 'drivers.approval.unique_pinfl',
    group: GROUP,
    title: 'Bitta JShShIR bilan faqat bitta haydovchi tasdiqlanadi',
    schema: z.boolean(),
    defaultValue: true,
    scopes: [],
  }),
  rejectReasons: defineSetting({
    key: 'drivers.approval.reject_reasons',
    group: GROUP,
    title: 'Arizani qaytarish sabablari',
    schema: z
      .array(ReasonSchema)
      .min(1)
      .max(40)
      .refine((v) => uniqueBy(v, (r) => r.code), 'Takrorlangan sabab kodi'),
    defaultValue: [
      { code: 'document_unreadable', title: "Hujjat rasmi o'qilmaydi" },
      { code: 'document_expired', title: "Hujjat muddati o'tgan" },
      { code: 'data_mismatch', title: "Ma'lumot hujjatga mos kelmaydi" },
      { code: 'document_missing', title: 'Kerakli hujjat yetishmaydi' },
      { code: 'duplicate_person', title: "Bu shaxs boshqa hisob bilan ro'yxatdan o'tgan" },
      { code: 'other', title: 'Boshqa sabab (izohda yoziladi)' },
    ],
    scopes: [],
  }),
  blockReasons: defineSetting({
    key: 'drivers.block.reasons',
    group: GROUP,
    title: 'Haydovchini bloklash sabablari',
    schema: z
      .array(ReasonSchema)
      .min(1)
      .max(40)
      .refine((v) => uniqueBy(v, (r) => r.code), 'Takrorlangan sabab kodi'),
    defaultValue: [
      { code: 'no_show_repeated', title: 'Buyurtmaga takror kelmaslik' },
      { code: 'fraud', title: 'Firibgarlik yoki soxta joylashuv' },
      { code: 'customer_complaints', title: 'Xaridor shikoyatlari' },
      { code: 'document_problem', title: 'Hujjat bilan muammo' },
      { code: 'own_request', title: "Haydovchining o'z iltimosi" },
      { code: 'other', title: 'Boshqa sabab (izohda yoziladi)' },
    ],
    scopes: [],
  }),
  timezone: defineSetting({
    key: 'drivers.documents.timezone',
    group: GROUP,
    title: "Hujjat muddati qaysi vaqt mintaqasi bo'yicha hisoblanadi",
    schema: z.string().regex(/^[A-Za-z]+(\/[A-Za-z_+-]+){1,2}$/),
    defaultValue: 'Asia/Tashkent',
    scopes: ['region'],
  }),
} as const;

export function driverSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(DRIVER_SETTINGS);
}

export type DriverReason = z.infer<typeof ReasonSchema>;

/** Everything the rules say for one region, read in one go. */
export interface DriverRules extends DriverRegistrationRulesDto {
  readonly requiredDocuments: Record<DriverTransport, string[]>;
  readonly requiredFields: Record<DriverTransport, DriverApplicationField[]>;
  readonly maxSubmits: number;
  readonly requireDocumentsAccepted: boolean;
  readonly uniquePinfl: boolean;
  readonly rejectReasons: DriverReason[];
  readonly blockReasons: DriverReason[];
  readonly timezone: string;
}

export async function loadDriverRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<DriverRules> {
  const s = DRIVER_SETTINGS;
  const [
    enabled,
    transports,
    minAgeYears,
    requiredFields,
    documentKinds,
    requiredDocuments,
    maxFileBytes,
    allowedContentTypes,
    maxSubmits,
    requireDocumentsAccepted,
    uniquePinfl,
    rejectReasons,
    blockReasons,
    timezone,
  ] = await Promise.all([
    settings.get(s.registrationEnabled, context),
    settings.get(s.transports, context),
    settings.get(s.minAgeYears, context),
    settings.get(s.requiredFields, context),
    settings.get(s.documentKinds, context),
    settings.get(s.requiredDocuments, context),
    settings.get(s.maxFileBytes, context),
    settings.get(s.allowedContentTypes, context),
    settings.get(s.maxSubmits, context),
    settings.get(s.requireDocumentsAccepted, context),
    settings.get(s.uniquePinfl, context),
    settings.get(s.rejectReasons, context),
    settings.get(s.blockReasons, context),
    settings.get(s.timezone, context),
  ]);
  // A required document that is not in the list of kinds could never be uploaded, so a
  // half-finished change of the two settings must not lock every applicant out.
  const known = new Set(documentKinds.map((k) => k.key));
  const knownOnly = Object.fromEntries(
    TRANSPORTS.map((t) => [t, requiredDocuments[t].filter((k) => known.has(k))]),
  ) as Record<DriverTransport, string[]>;
  return {
    enabled,
    transports,
    minAgeYears,
    requiredFields,
    documentKinds,
    requiredDocuments: knownOnly,
    maxFileBytes,
    allowedContentTypes,
    maxSubmits,
    requireDocumentsAccepted,
    uniquePinfl,
    rejectReasons,
    blockReasons,
    timezone,
  };
}
