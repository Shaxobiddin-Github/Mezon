import { parseSomInputToTiyinString } from '@mezon/ui';

export type PromoType = 'percent' | 'fixed_amount' | 'buy_x_get_y';
export type PromoScope = 'product' | 'category' | 'all';

export interface PromoForm {
  readonly name: string;
  readonly type: PromoType;
  readonly scope: PromoScope;
  readonly productId: string | null;
  readonly categoryId: string | null;
  /** "10" or "7,5" percent */
  readonly percent: string;
  /** so'm off per unit */
  readonly amount: string;
  readonly buyQty: string;
  readonly freeQty: string;
  /** "2026-12-05"; the promotion runs from the start of this local day */
  readonly startDate: string;
  /** "" = no end; otherwise through the end of this local day */
  readonly endDate: string;
}

export type PromoFormError =
  | 'aksiya.err.name'
  | 'aksiya.err.target'
  | 'aksiya.err.percent'
  | 'aksiya.err.amount'
  | 'aksiya.err.qty'
  | 'aksiya.err.dates';

function dayMs(date: string, endOfDay: boolean): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const d = endOfDay
    ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1, 0, 0, 0, 0)
    : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** "10" → 1000 bp, "7,5" → 750; null if not a percent in 0.01..100 with ≤ 2 decimals. */
export function percentToBp(raw: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (m === null) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bp >= 1 && bp <= 10_000 ? bp : null;
}

/** Builds the hub's create request (one shape per type and scope), or names the wrong field. */
export function promoRequest(f: PromoForm):
  | {
      readonly ok: true;
      readonly body: {
        name: string;
        type: PromoType;
        scope: PromoScope;
        targetProductId: string | null;
        targetCategoryId: string | null;
        discountPercentBp: number | null;
        discountAmount: string | null;
        buyQty: number | null;
        freeQty: number | null;
        startsAtMs: string;
        endsAtMs: string | null;
        isActive: boolean;
      };
    }
  | { readonly ok: false; readonly error: PromoFormError } {
  const name = f.name.trim();
  if (name.length < 1 || name.length > 200) return { ok: false, error: 'aksiya.err.name' };
  if (f.scope === 'product' && f.productId === null)
    return { ok: false, error: 'aksiya.err.target' };
  if (f.scope === 'category' && f.categoryId === null) {
    return { ok: false, error: 'aksiya.err.target' };
  }

  let discountPercentBp: number | null = null;
  let discountAmount: string | null = null;
  let buyQty: number | null = null;
  let freeQty: number | null = null;
  if (f.type === 'percent') {
    discountPercentBp = percentToBp(f.percent);
    if (discountPercentBp === null) return { ok: false, error: 'aksiya.err.percent' };
  } else if (f.type === 'fixed_amount') {
    try {
      const tiyin = BigInt(parseSomInputToTiyinString(f.amount));
      if (tiyin <= 0n) return { ok: false, error: 'aksiya.err.amount' };
      discountAmount = tiyin.toString();
    } catch {
      return { ok: false, error: 'aksiya.err.amount' };
    }
  } else {
    buyQty = /^\d{1,4}$/.test(f.buyQty.trim()) ? Number(f.buyQty.trim()) : 0;
    freeQty = /^\d{1,4}$/.test(f.freeQty.trim()) ? Number(f.freeQty.trim()) : 0;
    if (buyQty < 1 || freeQty < 1) return { ok: false, error: 'aksiya.err.qty' };
  }

  const start = dayMs(f.startDate, false);
  const end = f.endDate.trim() === '' ? null : dayMs(f.endDate, true);
  if (start === null || (f.endDate.trim() !== '' && (end === null || end <= start))) {
    return { ok: false, error: 'aksiya.err.dates' };
  }

  return {
    ok: true,
    body: {
      name,
      type: f.type,
      scope: f.scope,
      targetProductId: f.scope === 'product' ? f.productId : null,
      targetCategoryId: f.scope === 'category' ? f.categoryId : null,
      discountPercentBp,
      discountAmount,
      buyQty,
      freeQty,
      startsAtMs: String(start),
      endsAtMs: end === null ? null : String(end),
      isActive: true,
    },
  };
}

/** Is the promotion working right now (active and inside its dates)? */
export function promoRunning(
  p: { readonly isActive: boolean; readonly startsAtMs: string; readonly endsAtMs: string | null },
  nowMs: number = Date.now(),
): boolean {
  if (!p.isActive) return false;
  if (Number(p.startsAtMs) > nowMs) return false;
  return p.endsAtMs === null || Number(p.endsAtMs) > nowMs;
}
