import { parseQtyInputToMilliString } from '@mezon/ui';

type Unit = NonNullable<Parameters<typeof parseQtyInputToMilliString>[1]>;

export interface CountRow {
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  /** What the kassa thinks is on the shelf (milli-units), null when not tracked yet. */
  readonly expectedMilli: bigint | null;
  /** What the person counted, as typed; "" = not counted (left as it is). */
  readonly counted: string;
}

export interface CountPreview {
  /** Lines to send: only the counted ones. */
  readonly lines: readonly { readonly productId: string; readonly countedQty: string }[];
  readonly countedRows: number;
  /** Rows where the count differs from what the kassa expected. */
  readonly shortages: number;
  readonly surpluses: number;
}

/**
 * Turns the counted numbers into hub lines (milli-units) and says how many rows will be
 * written off or added. A blank row is skipped: the hub leaves that product as it is.
 */
export function planInventoryCount(
  rows: readonly CountRow[],
):
  | ({ readonly ok: true } & CountPreview)
  | { readonly ok: false; readonly row: number; readonly productName: string } {
  const lines: { productId: string; countedQty: string }[] = [];
  let shortages = 0;
  let surpluses = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (r === undefined || r.counted.trim() === '') continue;
    let milli: bigint;
    try {
      milli = BigInt(parseQtyInputToMilliString(r.counted, r.unit));
    } catch {
      return { ok: false, row: i, productName: r.productName };
    }
    if (milli < 0n) return { ok: false, row: i, productName: r.productName };
    lines.push({ productId: r.productId, countedQty: milli.toString() });
    const expected = r.expectedMilli ?? 0n;
    if (milli < expected) shortages += 1;
    else if (milli > expected) surpluses += 1;
  }
  return { ok: true, lines, countedRows: lines.length, shortages, surpluses };
}

/** Difference counted − expected, for the row hint ("−2", "+1.5"); null when not counted. */
export function countDiffMilli(row: CountRow): bigint | null {
  if (row.counted.trim() === '') return null;
  try {
    return BigInt(parseQtyInputToMilliString(row.counted, row.unit)) - (row.expectedMilli ?? 0n);
  } catch {
    return null;
  }
}
