/**
 * What an online payment provider needs about every paid line. Click and Payme both pass the
 * receipt on to the tax system, so a line without a classifier code cannot be paid online.
 * Money is whole tiyin; quantity is in thousandths, as on the kassa.
 */
export interface ReceiptLineInput {
  readonly title: string;
  /** Price of one unit, tiyin. */
  readonly unitPriceTiyin: number;
  /** Thousandths of a unit: 1500 = 1.5. */
  readonly quantityMilli: number;
  /** Line discount, tiyin. */
  readonly discountTiyin?: number;
  readonly mxik: string | null;
  readonly packageCode: string | null;
  /** Hundredths of a percent: 1200 = 12%. */
  readonly vatRateBp: number | null;
}

export interface ReceiptLine {
  readonly title: string;
  readonly unitPriceTiyin: number;
  readonly quantityMilli: number;
  readonly discountTiyin: number;
  /** What the customer pays for the line, tiyin. */
  readonly totalTiyin: number;
  /** VAT inside `totalTiyin`, tiyin. */
  readonly vatTiyin: number;
  readonly mxik: string;
  readonly packageCode: string;
  readonly vatRateBp: number;
}

export type ReceiptLineProblem = 'MXIK_MISSING' | 'PACKAGE_CODE_MISSING' | 'VAT_RATE_MISSING';

const MXIK = /^[0-9]{17}$/;

/** Why a product cannot be paid online yet; empty when it can. Shown to the merchant as a to-do. */
export function receiptLineProblems(
  line: Pick<ReceiptLineInput, 'mxik' | 'packageCode' | 'vatRateBp'>,
): ReceiptLineProblem[] {
  const problems: ReceiptLineProblem[] = [];
  if (line.mxik === null || !MXIK.test(line.mxik)) problems.push('MXIK_MISSING');
  if (line.packageCode === null || line.packageCode.trim() === '') {
    problems.push('PACKAGE_CODE_MISSING');
  }
  if (line.vatRateBp === null) problems.push('VAT_RATE_MISSING');
  return problems;
}

export type ReceiptResult =
  | { readonly ok: true; readonly lines: readonly ReceiptLine[]; readonly totalTiyin: number }
  | {
      readonly ok: false;
      readonly problems: readonly {
        readonly index: number;
        readonly title: string;
        readonly problems: readonly ReceiptLineProblem[];
      }[];
    };

/**
 * Turns order lines into receipt lines, or says which lines are not ready. VAT is the part of
 * the paid amount (prices include VAT): total * rate / (100% + rate), rounded to a tiyin.
 */
export function buildReceiptLines(inputs: readonly ReceiptLineInput[]): ReceiptResult {
  const problems = inputs
    .map((line, index) => ({ index, title: line.title, problems: receiptLineProblems(line) }))
    .filter((p) => p.problems.length > 0);
  if (problems.length > 0) return { ok: false, problems };
  const lines = inputs.map((line): ReceiptLine => {
    const discountTiyin = line.discountTiyin ?? 0;
    const gross = Math.round((line.unitPriceTiyin * line.quantityMilli) / 1000);
    const totalTiyin = Math.max(0, gross - discountTiyin);
    const vatRateBp = line.vatRateBp ?? 0;
    return {
      title: line.title,
      unitPriceTiyin: line.unitPriceTiyin,
      quantityMilli: line.quantityMilli,
      discountTiyin,
      totalTiyin,
      vatTiyin: Math.round((totalTiyin * vatRateBp) / (10_000 + vatRateBp)),
      mxik: line.mxik ?? '',
      packageCode: line.packageCode ?? '',
      vatRateBp,
    };
  });
  return { ok: true, lines, totalTiyin: lines.reduce((sum, l) => sum + l.totalTiyin, 0) };
}
