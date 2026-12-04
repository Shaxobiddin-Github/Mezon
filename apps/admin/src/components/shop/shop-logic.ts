import type { PublicShopProductDto } from '@mezon/contracts';

/**
 * C33: the pure rules behind the public shop page (filter, sort, cart math, phone input), kept
 * apart from the React code so they are tested on their own. Money is tiyin and quantity is
 * milli-units, as on the wire; no float math.
 */
export type ShopSort = 'default' | 'cheap' | 'expensive' | 'name';
export const SHOP_SORTS: readonly ShopSort[] = ['default', 'cheap', 'expensive', 'name'];

export type Cart = Readonly<Record<string, number>>;

export interface CartLine {
  readonly product: PublicShopProductDto;
  readonly qty: number;
  readonly total: bigint;
}

export const isWholeUnit = (unit: string): boolean => unit === 'dona' || unit === 'qadoq';
/** One "+" step: one piece, or 0.5 kg / l / m for goods sold by measure. */
export const stepOf = (unit: string): number => (isWholeUnit(unit) ? 1000 : 500);
/** Upper bound of one cart line (999 pieces / 999 kg): a typo must not make a giant order. */
export const MAX_QTY_MILLI = 999_000;

/** Line total in tiyin, rounded half up to whole tiyin (the server prices the order the same way). */
export function lineTotal(priceTiyin: string, qtyMilli: number): bigint {
  return (BigInt(priceTiyin) * BigInt(qtyMilli) + 500n) / 1000n;
}

/** Search text: lower case, every apostrophe form the same, spaces collapsed. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ʻʼ‘’`´']/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ShopFilter {
  readonly category: string | null;
  readonly search: string;
  readonly onlyAvailable: boolean;
  /** When set, only these product ids (the shopper's favourites). */
  readonly onlyIds: ReadonlySet<string> | null;
}

export function filterProducts(
  list: readonly PublicShopProductDto[],
  filter: ShopFilter,
): PublicShopProductDto[] {
  const words = normalizeText(filter.search).split(' ').filter(Boolean);
  return list.filter((p) => {
    if (filter.category !== null && p.category !== filter.category) return false;
    if (filter.onlyAvailable && !p.available) return false;
    if (filter.onlyIds !== null && !filter.onlyIds.has(p.id)) return false;
    if (words.length === 0) return true;
    const hay = normalizeText(`${p.name} ${p.category ?? ''}`);
    return words.every((w) => hay.includes(w));
  });
}

const nameCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/**
 * Stable sort that never mutates the input. Goods that are sold out always go last, so the first
 * screen is what can be bought; "default" keeps the shop's own order (by category, then name).
 */
export function sortProducts(
  list: readonly PublicShopProductDto[],
  sort: ShopSort,
): PublicShopProductDto[] {
  const indexed = list.map((p, i) => ({ p, i }));
  indexed.sort((a, b) => {
    if (a.p.available !== b.p.available) return a.p.available ? -1 : 1;
    let d = 0;
    if (sort === 'cheap' || sort === 'expensive') {
      const pa = BigInt(a.p.price);
      const pb = BigInt(b.p.price);
      d = pa === pb ? 0 : pa < pb ? -1 : 1;
      if (sort === 'expensive') d = -d;
    } else if (sort === 'name') {
      d = nameCollator.compare(a.p.name, b.p.name);
    }
    return d !== 0 ? d : a.i - b.i;
  });
  return indexed.map((x) => x.p);
}

/** Categories in the order they first appear, with how many goods each has. */
export function categoryCounts(
  list: readonly PublicShopProductDto[],
): { readonly name: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const p of list) {
    if (p.category !== null) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count }));
}

/** Cart lines for goods still on the shop page (a product taken off sale drops out). */
export function cartLines(cart: Cart, byId: ReadonlyMap<string, PublicShopProductDto>): CartLine[] {
  const out: CartLine[] = [];
  for (const [id, qty] of Object.entries(cart)) {
    const product = byId.get(id);
    if (product === undefined || qty <= 0) continue;
    out.push({ product, qty, total: lineTotal(product.price, qty) });
  }
  return out;
}

export function cartTotal(lines: readonly CartLine[]): bigint {
  return lines.reduce((sum, l) => sum + l.total, 0n);
}

/**
 * One "+" or "−" press on a product; reaching zero removes the line. The merchant's step and
 * minimum (sale rules) win over the unit's own step: the first "+" jumps to the minimum, a "−"
 * below it removes the line.
 */
export function bumpQty(cart: Cart, product: PublicShopProductDto, dir: 1 | -1): Cart {
  const step = product.qtyStep ? Number(product.qtyStep) : stepOf(product.unit);
  const min = product.minQty ? Number(product.minQty) : 0;
  const cur = cart[product.id] ?? 0;
  let next = cur + dir * step;
  if (dir === 1 && next < min) next = min;
  if (dir === -1 && next < Math.max(min, 1)) next = 0;
  return setQty(cart, product.id, Math.min(MAX_QTY_MILLI, Math.max(0, next)));
}

/** Cart lines that may not be delivered (pickup only). */
export function pickupOnlyLines(lines: readonly CartLine[]): CartLine[] {
  return lines.filter((l) => l.product.deliveryAllowed === false);
}

/** The highest age limit among the cart's goods, null when none has one. */
export function cartMinAge(lines: readonly CartLine[]): number | null {
  let max: number | null = null;
  for (const l of lines) {
    const a = l.product.minAge ?? null;
    if (a !== null && (max === null || a > max)) max = a;
  }
  return max;
}

export function setQty(cart: Cart, productId: string, qtyMilli: number): Cart {
  const copy: Record<string, number> = { ...cart };
  if (qtyMilli <= 0) delete copy[productId];
  else copy[productId] = Math.min(MAX_QTY_MILLI, qtyMilli);
  return copy;
}

/**
 * Phone field as the shopper types: digits only, shown as `+998 90 123 45 67`. A number typed
 * without the country code (`901234567`) gets it added.
 */
export function formatPhoneInput(raw: string): string {
  let digits = raw.replace(/\D/g, '');
  if (!digits.startsWith('998')) digits = `998${digits}`;
  digits = digits.slice(0, 12);
  const parts = [digits.slice(0, 3), digits.slice(3, 5), digits.slice(5, 8), digits.slice(8, 10)];
  parts.push(digits.slice(10, 12));
  return `+${parts.filter(Boolean).join(' ')}`;
}

/** A full Uzbek mobile number: +998 and nine more digits. */
export function isValidPhone(value: string): boolean {
  return /^998\d{9}$/.test(value.replace(/\D/g, ''));
}

/** Pick a stable soft colour for a product without a photo (same name → same colour). */
export function toneIndex(name: string, tones: number): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return h % tones;
}
