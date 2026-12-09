import { parseQtyInputToMilliString, parseSomInputToTiyinString } from '@mezon/ui';

type Unit = NonNullable<Parameters<typeof parseQtyInputToMilliString>[1]>;

export interface OrderRow {
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly qty: string;
}

export type OrderFormError =
  | 'buyurtma.err.customer'
  | 'buyurtma.err.empty'
  | 'buyurtma.err.qty'
  | 'buyurtma.err.due'
  | 'buyurtma.err.amount';

/** Payment methods offered for an order's advance and final payment. */
export const ORDER_PAY_METHODS = ['cash', 'card', 'other'] as const;
export type OrderPayMethod = (typeof ORDER_PAY_METHODS)[number];

/** End of that local day ("ready by 5 Dec" = until 23:59 on 5 Dec). */
function dueToMs(date: string): string | null | undefined {
  if (date.trim() === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  if (Number.isNaN(d.getTime()) || d.getDate() !== Number(m[3])) return undefined;
  return String(d.getTime());
}

/** The new-order form → hub create request (catalog lines in milli-units), or the wrong field. */
export function orderRequest(input: {
  readonly customerName: string;
  readonly customerPhone: string;
  readonly dueDate: string;
  readonly note: string;
  readonly rows: readonly OrderRow[];
}):
  | {
      readonly ok: true;
      readonly body: {
        customerName: string;
        customerPhone?: string;
        dueAtMs: string | null;
        note: string | null;
        confirmImmediately: true;
        lines: { kind: 'catalog'; productId: string; qty: string }[];
      };
    }
  | { readonly ok: false; readonly error: OrderFormError; readonly productName?: string } {
  const name = input.customerName.trim();
  if (name.length < 1 || name.length > 120) return { ok: false, error: 'buyurtma.err.customer' };
  if (input.rows.length === 0) return { ok: false, error: 'buyurtma.err.empty' };
  const lines: { kind: 'catalog'; productId: string; qty: string }[] = [];
  for (const r of input.rows) {
    let milli: bigint;
    try {
      milli = BigInt(parseQtyInputToMilliString(r.qty, r.unit));
    } catch {
      return { ok: false, error: 'buyurtma.err.qty', productName: r.productName };
    }
    if (milli <= 0n) return { ok: false, error: 'buyurtma.err.qty', productName: r.productName };
    lines.push({ kind: 'catalog', productId: r.productId, qty: milli.toString() });
  }
  const due = dueToMs(input.dueDate);
  if (due === undefined) return { ok: false, error: 'buyurtma.err.due' };
  const phone = input.customerPhone.trim();
  return {
    ok: true,
    body: {
      customerName: name,
      ...(phone === '' ? {} : { customerPhone: phone }),
      dueAtMs: due,
      note: input.note.trim() === '' ? null : input.note.trim(),
      confirmImmediately: true,
      lines,
    },
  };
}

export type OrderPaymentRow =
  | { method: 'cash'; tenderedAmount: string; amount: string }
  | { method: 'card' | 'other'; amount: string };

/** A payment row for an exact amount in tiyin (cash: tendered = amount, no change). */
export function rowForTiyin(method: OrderPayMethod, tiyin: bigint): OrderPaymentRow {
  const amount = tiyin.toString();
  return method === 'cash' ? { method, tenderedAmount: amount, amount } : { method, amount };
}

/**
 * One payment row for the hub: cash carries the tendered amount, other methods the amount.
 * `max` (tiyin) caps it: an advance never exceeds what is left to pay.
 */
export function paymentRow(
  method: OrderPayMethod,
  amountSom: string,
  max: bigint,
):
  | { readonly ok: true; readonly tiyin: bigint; readonly row: OrderPaymentRow }
  | { readonly ok: false; readonly error: 'buyurtma.err.amount' } {
  let tiyin: bigint;
  try {
    tiyin = BigInt(parseSomInputToTiyinString(amountSom));
  } catch {
    return { ok: false, error: 'buyurtma.err.amount' };
  }
  if (tiyin <= 0n || tiyin > max) return { ok: false, error: 'buyurtma.err.amount' };
  return { ok: true, tiyin, row: rowForTiyin(method, tiyin) };
}
