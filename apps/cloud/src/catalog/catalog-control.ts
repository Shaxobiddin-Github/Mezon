import { z } from 'zod';
import { defineSetting } from '../settings/registry.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';

const GROUP = 'Katalog nazorati';
const SCOPES = ['region', 'organization'] as const;

const terms = z.array(z.string().trim().min(2).max(60)).max(500);

/**
 * Catalog control (specification 12.5) and the fiscal fields prepared early (28.7). Which
 * categories are forbidden, whether a photo is required, which VAT rates exist: none of these
 * is decided, so each is a setting. Everything is off until switched on.
 */
export const CATALOG_CONTROL_SETTINGS = {
  enabled: defineSetting({
    key: 'catalog.control.enabled',
    group: GROUP,
    title: 'Katalog nazorati yoqilgan',
    schema: z.boolean(),
    defaultValue: false,
    scopes: [...SCOPES],
  }),
  forbiddenCategoryTerms: defineSetting({
    key: 'catalog.control.forbidden_category_terms',
    group: GROUP,
    title: "Taqiqlangan toifalar (toifa nomidagi so'z boshlanishi bo'yicha)",
    schema: terms,
    // A starting list, not a legal opinion: the lawyer role edits it in the panel.
    defaultValue: ['alkogol', 'spirtli', 'tamaki', 'sigaret', 'qurol', 'pirotexnika'],
    scopes: [...SCOPES],
  }),
  forbiddenProductTerms: defineSetting({
    key: 'catalog.control.forbidden_product_terms',
    group: GROUP,
    title: "Taqiqlangan mahsulot so'zlari (mahsulot nomidagi so'z boshlanishi bo'yicha)",
    schema: terms,
    defaultValue: [] as string[],
    scopes: [...SCOPES],
  }),
  requirePhoto: defineSetting({
    key: 'catalog.control.require_photo',
    group: GROUP,
    title: 'Rasmsiz mahsulot belgilanadi',
    schema: z.boolean(),
    defaultValue: true,
    scopes: [...SCOPES],
  }),
  requirePrice: defineSetting({
    key: 'catalog.control.require_price',
    group: GROUP,
    title: 'Narxsiz mahsulot belgilanadi',
    schema: z.boolean(),
    defaultValue: true,
    scopes: [...SCOPES],
  }),
  fiscalRequired: defineSetting({
    key: 'catalog.control.fiscal.required',
    group: GROUP,
    title: "MXIK va qadoq kodi bo'sh bo'lsa belgilanadi (o'chiq bo'lsa faqat format tekshiriladi)",
    schema: z.boolean(),
    defaultValue: false,
    scopes: [...SCOPES],
  }),
  mxikPattern: defineSetting({
    key: 'catalog.control.fiscal.mxik_pattern',
    group: GROUP,
    title: 'MXIK kodi formati (regular ifoda)',
    schema: z.string().min(1).max(200).refine(isRegExp, 'Regular ifoda xato'),
    defaultValue: '^[0-9]{17}$',
    scopes: [],
  }),
  packageCodePattern: defineSetting({
    key: 'catalog.control.fiscal.package_code_pattern',
    group: GROUP,
    title: 'Qadoq kodi formati (regular ifoda)',
    schema: z.string().min(1).max(200).refine(isRegExp, 'Regular ifoda xato'),
    defaultValue: '^[0-9]{1,20}$',
    scopes: [],
  }),
  allowedVatRatesBp: defineSetting({
    key: 'catalog.control.fiscal.allowed_vat_rates_bp',
    group: GROUP,
    title: 'Ruxsat etilgan QQS stavkalari (foizning yuzdan biri: 1200 = 12%)',
    schema: z.array(z.number().int().min(0).max(10_000)).min(1).max(20),
    defaultValue: [0, 1200],
    scopes: [],
  }),
} as const;

function isRegExp(source: string): boolean {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

export const CATALOG_FLAG_CODES = [
  'FORBIDDEN_CATEGORY',
  'FORBIDDEN_PRODUCT',
  'PHOTO_MISSING',
  'PRICE_MISSING',
  'MXIK_MISSING',
  'MXIK_FORMAT',
  'PACKAGE_CODE_MISSING',
  'PACKAGE_CODE_FORMAT',
  'VAT_RATE_NOT_ALLOWED',
] as const;
export type CatalogFlagCode = (typeof CATALOG_FLAG_CODES)[number];

/** `block`: must not be shown to buyers; `warn`: a to-do for the merchant. */
export type CatalogFlagSeverity = 'block' | 'warn';

export const CATALOG_FLAG_SEVERITY: Record<CatalogFlagCode, CatalogFlagSeverity> = {
  FORBIDDEN_CATEGORY: 'block',
  FORBIDDEN_PRODUCT: 'block',
  PHOTO_MISSING: 'warn',
  PRICE_MISSING: 'warn',
  MXIK_MISSING: 'warn',
  MXIK_FORMAT: 'warn',
  PACKAGE_CODE_MISSING: 'warn',
  PACKAGE_CODE_FORMAT: 'warn',
  VAT_RATE_NOT_ALLOWED: 'warn',
};

export interface CatalogControlRules {
  readonly forbiddenCategoryTerms: readonly string[];
  readonly forbiddenProductTerms: readonly string[];
  readonly requirePhoto: boolean;
  readonly requirePrice: boolean;
  readonly fiscalRequired: boolean;
  readonly mxikPattern: RegExp;
  readonly packageCodePattern: RegExp;
  readonly allowedVatRatesBp: readonly number[];
}

export interface CatalogControlProduct {
  readonly name: string;
  /** Names of the product's category and of every category above it. */
  readonly categoryPath: readonly string[];
  readonly hasPrice: boolean;
  readonly hasPhoto: boolean;
  readonly mxik: string | null;
  readonly packageCode: string | null;
  readonly vatRateBp: number | null;
}

/** Lower case, apostrophe variants removed, split into words: "Tamaki mahsulotlari" -> [tamaki, mahsulotlari]. */
function words(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’‘ʻʼ`]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
}

/**
 * A term matches when the text has the term's words in a row, the last one as a word start:
 * "sigaret" matches "Sigaretalar", "spirtli ichimlik" matches "Spirtli ichimliklar", and
 * "nos" would match "noski", which is why short terms are a bad idea.
 */
export function matchesTerm(text: string, term: string): boolean {
  const haystack = words(text);
  const needle = words(term);
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    const ok = needle.every((w, i) =>
      i === needle.length - 1 ? haystack[start + i].startsWith(w) : haystack[start + i] === w,
    );
    if (ok) return true;
  }
  return false;
}

/**
 * Fiscal fields are optional until fiscalization is switched on, so an empty value is a problem
 * only when `fiscalRequired`; a filled value must always have the right format.
 */
export function fiscalFieldFlags(
  product: Pick<CatalogControlProduct, 'mxik' | 'packageCode' | 'vatRateBp'>,
  rules: Pick<
    CatalogControlRules,
    'fiscalRequired' | 'mxikPattern' | 'packageCodePattern' | 'allowedVatRatesBp'
  >,
): CatalogFlagCode[] {
  const flags: CatalogFlagCode[] = [];
  const mxik = product.mxik?.trim() ?? '';
  const packageCode = product.packageCode?.trim() ?? '';
  if (mxik === '') {
    if (rules.fiscalRequired) flags.push('MXIK_MISSING');
  } else if (!rules.mxikPattern.test(mxik)) {
    flags.push('MXIK_FORMAT');
  }
  if (packageCode === '') {
    if (rules.fiscalRequired) flags.push('PACKAGE_CODE_MISSING');
  } else if (!rules.packageCodePattern.test(packageCode)) {
    flags.push('PACKAGE_CODE_FORMAT');
  }
  if (product.vatRateBp !== null && !rules.allowedVatRatesBp.includes(product.vatRateBp)) {
    flags.push('VAT_RATE_NOT_ALLOWED');
  }
  return flags;
}

export function catalogFlags(
  product: CatalogControlProduct,
  rules: CatalogControlRules,
): CatalogFlagCode[] {
  const flags: CatalogFlagCode[] = [];
  if (
    product.categoryPath.some((name) =>
      rules.forbiddenCategoryTerms.some((term) => matchesTerm(name, term)),
    )
  ) {
    flags.push('FORBIDDEN_CATEGORY');
  }
  if (rules.forbiddenProductTerms.some((term) => matchesTerm(product.name, term))) {
    flags.push('FORBIDDEN_PRODUCT');
  }
  if (rules.requirePhoto && !product.hasPhoto) flags.push('PHOTO_MISSING');
  if (rules.requirePrice && !product.hasPrice) flags.push('PRICE_MISSING');
  flags.push(...fiscalFieldFlags(product, rules));
  return flags;
}

/** Category names from the product's own category up to the root; survives a broken parent loop. */
export function categoryPath(
  categoryId: string | null,
  categories: ReadonlyMap<string, { readonly name: string; readonly parentId: string | null }>,
): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  let current = categoryId;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const category = categories.get(current);
    if (!category) break;
    path.push(category.name);
    current = category.parentId;
  }
  return path;
}

/** The rules in force for one organization, or `null` while catalog control is switched off. */
export async function loadCatalogControlRules(
  settings: SettingsService,
  context: SettingContext,
): Promise<CatalogControlRules | null> {
  const s = CATALOG_CONTROL_SETTINGS;
  if (!(await settings.get(s.enabled, context))) return null;
  const [
    forbiddenCategoryTerms,
    forbiddenProductTerms,
    requirePhoto,
    requirePrice,
    fiscalRequired,
    mxikPattern,
    packageCodePattern,
    allowedVatRatesBp,
  ] = await Promise.all([
    settings.get(s.forbiddenCategoryTerms, context),
    settings.get(s.forbiddenProductTerms, context),
    settings.get(s.requirePhoto, context),
    settings.get(s.requirePrice, context),
    settings.get(s.fiscalRequired, context),
    settings.get(s.mxikPattern, context),
    settings.get(s.packageCodePattern, context),
    settings.get(s.allowedVatRatesBp, context),
  ]);
  return {
    forbiddenCategoryTerms,
    forbiddenProductTerms,
    requirePhoto,
    requirePrice,
    fiscalRequired,
    mxikPattern: new RegExp(mxikPattern),
    packageCodePattern: new RegExp(packageCodePattern),
    allowedVatRatesBp,
  };
}
