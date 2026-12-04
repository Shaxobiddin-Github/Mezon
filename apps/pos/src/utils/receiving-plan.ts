import type { ReceivingLineInputSchema } from '@mezon/contracts';
import { parseQtyInputToMilliString, parseSomInputToTiyinString } from '@mezon/ui';
import type { z } from 'zod';

/** A receiving line as the hub's request accepts it (plain strings, before parsing). */
export type ReceivingLineInput = z.input<typeof ReceivingLineInputSchema>;

type Unit = Parameters<typeof parseQtyInputToMilliString>[1];

/** One row of the "new receiving" form, as the person typed it. */
export interface ReceivingRow {
  readonly productId: string;
  readonly productName: string;
  readonly unit: NonNullable<Unit>;
  /** "10", "2,5" */
  readonly qty: string;
  /** Cost the supplier asks for this row, in so'm: per unit or for the whole row. */
  readonly cost: string;
  readonly costMode: 'unit' | 'total';
  /** Supplier did not say the price yet: stock comes in now, the debt is confirmed later. */
  readonly costUnknown: boolean;
  /** "2027-03-01" from a date input, or "" */
  readonly expiry: string;
}

export type ReceivingRowError = 'kirim.err.qty' | 'kirim.err.cost' | 'kirim.err.expiry';

export interface PlannedLine {
  readonly line: ReceivingLineInput;
  /** Total cost of the row in tiyin ("0" when unknown). */
  readonly totalTiyin: bigint;
}

/** Row total in tiyin: unit price × qty (rounded half-up to a tiyin) or the typed total. */
export function rowTotalTiyin(qtyMilli: bigint, costTiyin: bigint, mode: 'unit' | 'total'): bigint {
  if (mode === 'total') return costTiyin;
  return (costTiyin * qtyMilli + 500n) / 1000n;
}

function expiryToMs(value: string): { readonly ms: string | null } | null {
  if (value.trim() === '') return { ms: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  // End of that local day: goods are good through the date printed on them.
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  if (Number.isNaN(d.getTime()) || d.getDate() !== Number(m[3])) return null;
  return { ms: String(d.getTime()) };
}

/**
 * Turns the form rows into hub receiving lines (qty in milli-units, cost in tiyin), or says
 * which row is wrong. Money never goes through a float.
 */
export function planReceiving(
  rows: readonly ReceivingRow[],
):
  | { readonly ok: true; readonly lines: readonly PlannedLine[]; readonly knownTotal: bigint }
  | { readonly ok: false; readonly row: number; readonly error: ReceivingRowError } {
  const lines: PlannedLine[] = [];
  let knownTotal = 0n;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (r === undefined) continue;
    let qtyMilli: bigint;
    try {
      qtyMilli = BigInt(parseQtyInputToMilliString(r.qty, r.unit));
    } catch {
      return { ok: false, row: i, error: 'kirim.err.qty' };
    }
    if (qtyMilli <= 0n) return { ok: false, row: i, error: 'kirim.err.qty' };

    let total = 0n;
    if (!r.costUnknown) {
      let cost: bigint;
      try {
        cost = BigInt(parseSomInputToTiyinString(r.cost));
      } catch {
        return { ok: false, row: i, error: 'kirim.err.cost' };
      }
      if (cost < 0n) return { ok: false, row: i, error: 'kirim.err.cost' };
      total = rowTotalTiyin(qtyMilli, cost, r.costMode);
    }

    const expiry = expiryToMs(r.expiry);
    if (expiry === null) return { ok: false, row: i, error: 'kirim.err.expiry' };

    lines.push({
      line: {
        productId: r.productId,
        qty: qtyMilli.toString(),
        costUnknown: r.costUnknown,
        totalCostValue: r.costUnknown ? null : total.toString(),
        expiryDateMs: expiry.ms,
      },
      totalTiyin: total,
    });
    knownTotal += total;
  }
  return { ok: true, lines, knownTotal };
}
