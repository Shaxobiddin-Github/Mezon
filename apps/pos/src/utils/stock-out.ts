import { parseQtyInputToMilliString } from '@mezon/ui';

type Unit = NonNullable<Parameters<typeof parseQtyInputToMilliString>[1]>;

/** Why goods leave the shelf without a sale (the hub's outbound reasons a person may pick). */
export const WRITE_OFF_REASONS = ['damaged', 'broken', 'lost', 'personal', 'adjustment'] as const;
export type WriteOffReason = (typeof WRITE_OFF_REASONS)[number];

function toMilli(input: string, unit: Unit): bigint | null {
  try {
    const milli = BigInt(parseQtyInputToMilliString(input, unit));
    return milli > 0n ? milli : null;
  } catch {
    return null;
  }
}

/**
 * Checks a write-off: a positive amount in the product's unit, not more than is on the shelf
 * (the hub is asked to block a negative stock too).
 */
export function planWriteOff(input: {
  readonly qty: string;
  readonly unit: Unit;
  readonly onHandMilli: bigint | null;
}):
  | { readonly ok: true; readonly qtyMilli: bigint }
  | { readonly ok: false; readonly error: 'chiqarish.err.qty' | 'chiqarish.err.more' } {
  const milli = toMilli(input.qty, input.unit);
  if (milli === null) return { ok: false, error: 'chiqarish.err.qty' };
  if (input.onHandMilli !== null && milli > input.onHandMilli) {
    return { ok: false, error: 'chiqarish.err.more' };
  }
  return { ok: true, qtyMilli: milli };
}

export interface ReturnLineInput {
  readonly receivingLineId: string;
  readonly productName: string;
  readonly unit: Unit;
  /** Received and already returned, milli-units. */
  readonly qty: bigint;
  readonly returnedQty: bigint;
  /** What the person typed to return now; "" = nothing from this line. */
  readonly input: string;
}

/** Lines of a return to the supplier, each not more than is left of that receiving line. */
export function planSupplierReturn(lines: readonly ReturnLineInput[]):
  | {
      readonly ok: true;
      readonly items: readonly { readonly receivingLineId: string; readonly qty: string }[];
    }
  | {
      readonly ok: false;
      readonly error: 'chiqarish.err.qty' | 'chiqarish.err.more' | 'chiqarish.err.none';
      readonly productName?: string;
    } {
  const items: { receivingLineId: string; qty: string }[] = [];
  for (const l of lines) {
    if (l.input.trim() === '') continue;
    const milli = toMilli(l.input, l.unit);
    if (milli === null)
      return { ok: false, error: 'chiqarish.err.qty', productName: l.productName };
    if (milli > l.qty - l.returnedQty) {
      return { ok: false, error: 'chiqarish.err.more', productName: l.productName };
    }
    items.push({ receivingLineId: l.receivingLineId, qty: milli.toString() });
  }
  if (items.length === 0) return { ok: false, error: 'chiqarish.err.none' };
  return { ok: true, items };
}
