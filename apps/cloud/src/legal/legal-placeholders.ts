import type { PlatformLocale } from '@mezon/contracts';

export type LocalizedLegalText = { readonly 'uz-Latn': string } & Partial<
  Record<Exclude<PlatformLocale, 'uz-Latn'>, string>
>;

export interface LegalPlaceholder {
  readonly kind: string;
  readonly title: LocalizedLegalText;
  readonly body: LocalizedLegalText;
}

const NOTICE_UZ =
  "**LOYIHA.** Bu namunaviy matn: yurist tasdiqlamagan va huquqiy kuchga ega emas. Yakuniy matn yurist xulosasidan keyin yangi versiya sifatida e'lon qilinadi.";
const NOTICE_RU =
  '**ПРОЕКТ.** Это текст-заготовка: он не утверждён юристом и не имеет юридической силы. Окончательный текст будет опубликован новой версией после заключения юриста.';

function placeholder(kind: string, uz: string, ru: string, topicsUz: string): LegalPlaceholder {
  return {
    kind,
    title: { 'uz-Latn': uz, ru },
    body: {
      'uz-Latn': `# ${uz}\n\n${NOTICE_UZ}\n\nBu hujjatda yoritiladigan mavzular: ${topicsUz}.`,
      ru: `# ${ru}\n\n${NOTICE_RU}`,
    },
  };
}

/**
 * The documents of specification 12.16 with placeholder texts, so the mechanism can be tried on
 * staging before the lawyer writes the real ones. `legal seed` saves them as drafts only; nothing
 * is shown to anyone until a person publishes a version and switches the mechanism on.
 */
export const LEGAL_PLACEHOLDERS: readonly LegalPlaceholder[] = [
  placeholder(
    'public_offer',
    'Ommaviy oferta va foydalanish qoidalari',
    'Публичная оферта и правила пользования',
    'buyurtma berish va bekor qilish, narx va yetkazish haqi, qaytarish va shikoyat tartibi, taqiqlangan yuklar, javobgarlik chegaralari',
  ),
  placeholder(
    'privacy_policy',
    "Maxfiylik siyosati va shaxsiy ma'lumotlarga rozilik",
    'Политика конфиденциальности и согласие на обработку персональных данных',
    "qaysi ma'lumot yig'iladi (telefon, joylashuv, hujjat rasmlari), nima uchun, qancha saqlanadi, kimga beriladi, o'chirish va nusxa olish huquqi",
  ),
  placeholder(
    'merchant_agreement',
    'Sotuvchi bilan shartnoma',
    'Договор с продавцом',
    'platforma haqi, hisob-kitob, javobgarlik, katalog qoidalari',
  ),
  placeholder(
    'driver_agreement',
    'Haydovchi bilan shartnoma',
    'Договор с водителем',
    'maqom, haq, naqd pul bilan ishlash, javobgarlik',
  ),
  placeholder(
    'risk_fund_rules',
    "Xavf jamg'armasi nizomi",
    'Положение о рисковом фонде',
    "jamg'arma manbalari, qaysi holatda to'lanadi, to'lov chegaralari",
  ),
  placeholder(
    'staff_rules',
    'Xodimlar uchun ichki tartib va maxfiylik majburiyati',
    'Внутренний порядок и обязательство о конфиденциальности для сотрудников',
    "xodim nimani ko'ra oladi, ma'lumotni oshkor qilmaslik, harakatlar auditi",
  ),
  placeholder(
    'dispute_rules',
    'Nizolarni hal qilish tartibi',
    'Порядок разрешения споров',
    "shikoyat qayerga beriladi, ko'rib chiqish muddati, dalillar, qaror ustidan shikoyat",
  ),
];
