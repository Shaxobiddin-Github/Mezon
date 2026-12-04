import { z } from 'zod';
import { type SettingDefinition, defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Qaytarish va almashtirish';
const key = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

/** One reason a customer may give, with the rule that follows from it. */
const ReturnReasonSchema = z.strictObject({
  key,
  /** Short Uzbek label shown to the customer and in the panel. */
  title: z.string().min(1).max(120),
  /** How long after the hand-over the request is taken, minutes. */
  windowMin: z.number().int().min(1).max(525_600),
  photoRequired: z.boolean(),
  /** Who bears the refund. A dispatcher may still move it, for example to the risk fund. */
  payer: z.enum(['merchant', 'courier']),
  /** Whether the delivery fee the customer paid comes back with the goods money. */
  refundDeliveryFee: z.boolean(),
  exchangeAllowed: z.boolean(),
  /** Order kinds the reason is offered for; every kind when absent. */
  orderKinds: z.array(key).min(1).max(20).optional(),
  /** A fault, so it holds even for goods that otherwise cannot be returned (medicines). */
  coversNonReturnable: z.boolean(),
});
export type ReturnReasonRule = z.infer<typeof ReturnReasonSchema>;

/**
 * Returns and exchanges (specification 12.4). The table of the specification is the default; the
 * windows and the list of goods that cannot be returned wait for the lawyer, so all are settings.
 */
export const RETURN_SETTINGS = {
  enabled: defineSetting({
    key: 'delivery.returns.enabled',
    group: GROUP,
    title: 'Qaytarish va almashtirish arizalari qabul qilinadi',
    schema: z.boolean(),
    defaultValue: false,
    scopes: ['region', 'organization'],
  }),
  reasons: defineSetting({
    key: 'delivery.returns.reasons',
    group: GROUP,
    title: "Qaytarish sabablari: muddat, rasm, kim to'laydi",
    schema: z
      .array(ReturnReasonSchema)
      .min(1)
      .max(30)
      .refine((list) => new Set(list.map((r) => r.key)).size === list.length, {
        message: 'Reason keys must be unique',
      }),
    defaultValue: [
      {
        key: 'wrong_or_damaged_item',
        title: "Noto'g'ri yoki shikastlangan tovar",
        windowMin: 1440,
        photoRequired: true,
        payer: 'merchant',
        refundDeliveryFee: true,
        exchangeAllowed: true,
        coversNonReturnable: true,
      },
      {
        key: 'damaged_in_transit',
        title: "Yo'lda shikastlangan",
        // "At the hand-over": half an hour is given to notice and take a photo.
        windowMin: 30,
        photoRequired: true,
        payer: 'courier',
        refundDeliveryFee: true,
        exchangeAllowed: false,
        coversNonReturnable: true,
      },
      {
        key: 'poor_food_quality',
        title: 'Tayyor taom sifatsiz',
        windowMin: 60,
        photoRequired: true,
        payer: 'merchant',
        refundDeliveryFee: true,
        exchangeAllowed: true,
        orderKinds: ['prepared_food'],
        coversNonReturnable: true,
      },
      {
        key: 'changed_mind',
        title: 'Tovar yoqmadi (sifatli tovar)',
        // Ten days until the lawyer names the term of the consumer rights law.
        windowMin: 14_400,
        photoRequired: false,
        payer: 'merchant',
        // The customer brings the goods back to the shop; the delivery fee does not come back.
        refundDeliveryFee: false,
        exchangeAllowed: true,
        coversNonReturnable: false,
      },
    ] satisfies ReturnReasonRule[],
    scopes: ['region', 'organization'],
  }),
  nonReturnableKinds: defineSetting({
    key: 'delivery.returns.non_returnable_kinds',
    group: GROUP,
    title: 'Qaytarilmaydigan buyurtma turlari (faqat nuqson sababli qaytariladi)',
    schema: z.array(key).max(40),
    defaultValue: ['medicine'],
    scopes: ['region'],
  }),
  dispatcherReviewRequired: defineSetting({
    key: 'delivery.returns.dispatcher_review_required',
    group: GROUP,
    title: "Sotuvchi rozi bo'lgandan keyin dispetcher ham tasdiqlaydi",
    schema: z.boolean(),
    defaultValue: true,
    scopes: ['region', 'organization'],
  }),
} as const;

export function returnSettingDefinitions(): SettingDefinition<unknown>[] {
  return Object.values(RETURN_SETTINGS);
}

export interface ReturnRules {
  readonly enabled: boolean;
  readonly reasons: readonly ReturnReasonRule[];
  readonly nonReturnableKinds: readonly string[];
  readonly dispatcherReviewRequired: boolean;
}

export async function loadReturnRules(
  settings: SettingsService,
  context: SettingContext = {},
): Promise<ReturnRules> {
  const s = RETURN_SETTINGS;
  const [enabled, reasons, nonReturnableKinds, dispatcherReviewRequired] = await Promise.all([
    settings.get(s.enabled, context),
    settings.get(s.reasons, context),
    settings.get(s.nonReturnableKinds, context),
    settings.get(s.dispatcherReviewRequired, context),
  ]);
  return { enabled, reasons, nonReturnableKinds, dispatcherReviewRequired };
}
