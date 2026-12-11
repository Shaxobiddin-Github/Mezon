import { DomainError } from './errors.js';

/** A product's sale rules as every app reads them; quantities in milli-units. */
export interface ProductSaleRuleValues {
  readonly minAge: number | null;
  readonly prescriptionRequired: boolean;
  readonly onlineSaleAllowed: boolean;
  readonly deliveryAllowed: boolean;
  readonly qtyStep: bigint | null;
  readonly minQty: bigint | null;
  readonly approxWeight: boolean;
  readonly markingRequired: boolean;
  readonly licenceKind: string | null;
}

/** No row = no restriction. */
export const NO_SALE_RULES: ProductSaleRuleValues = Object.freeze({
  minAge: null,
  prescriptionRequired: false,
  onlineSaleAllowed: true,
  deliveryAllowed: true,
  qtyStep: null,
  minQty: null,
  approxWeight: false,
  markingRequired: false,
  licenceKind: null,
});

/** True when the values equal "no restriction" (the row can be tombstoned). */
export function isUnrestricted(r: ProductSaleRuleValues): boolean {
  return (
    r.minAge === null &&
    !r.prescriptionRequired &&
    r.onlineSaleAllowed &&
    r.deliveryAllowed &&
    r.qtyStep === null &&
    r.minQty === null &&
    !r.approxWeight &&
    !r.markingRequired &&
    r.licenceKind === null
  );
}

/**
 * Throws `QTY_RULE_VIOLATION` when `qtyMilli` is below the product's minimum or not a multiple of
 * its step (counted from the minimum when both are set, from zero otherwise).
 */
export function assertSaleQuantity(rules: ProductSaleRuleValues, qtyMilli: bigint): void {
  const min = rules.minQty ?? 0n;
  if (rules.minQty !== null && qtyMilli < rules.minQty) {
    throw new DomainError('QTY_RULE_VIOLATION', 'Quantity is below the minimum for this product', {
      details: { minQty: rules.minQty.toString(), qtyStep: rules.qtyStep?.toString() ?? null },
    });
  }
  if (rules.qtyStep !== null && rules.qtyStep > 0n && (qtyMilli - min) % rules.qtyStep !== 0n) {
    throw new DomainError(
      'QTY_RULE_VIOLATION',
      'Quantity does not match the step for this product',
      {
        details: { minQty: rules.minQty?.toString() ?? null, qtyStep: rules.qtyStep.toString() },
      },
    );
  }
}
