import { NO_SALE_RULES, type ProductSaleRuleValues, type UuidV7 } from '@mezon/domain';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { productSaleRules } from './schema/index.js';

export type ProductSaleRulesRow = typeof productSaleRules.$inferSelect;

export function saleRuleValuesOf(row: ProductSaleRulesRow | undefined): ProductSaleRuleValues {
  if (row === undefined) return NO_SALE_RULES;
  return {
    minAge: row.minAge,
    prescriptionRequired: row.prescriptionRequired,
    onlineSaleAllowed: row.onlineSaleAllowed,
    deliveryAllowed: row.deliveryAllowed,
    qtyStep: row.qtyStep,
    minQty: row.minQty,
    approxWeight: row.approxWeight,
    markingRequired: row.markingRequired,
    licenceKind: row.licenceKind,
  };
}

/** Live sale-rule rows keyed by product (all products when `productIds` is undefined). */
export function readSaleRulesSync(
  db: BetterSQLite3Database,
  organizationId: UuidV7,
  productIds?: readonly UuidV7[],
): ReadonlyMap<UuidV7, ProductSaleRulesRow> {
  if (productIds !== undefined && productIds.length === 0) return new Map();
  const conds = [
    eq(productSaleRules.organizationId, organizationId),
    isNull(productSaleRules.deletedAtMs),
  ];
  if (productIds !== undefined) {
    conds.push(inArray(productSaleRules.productId, [...new Set(productIds)]));
  }
  const rows = db
    .select()
    .from(productSaleRules)
    .where(and(...conds))
    .all();
  return new Map(rows.map((r) => [r.productId, r]));
}

/** One product's rules (no row = no restriction). */
export function readProductSaleRulesSync(
  db: BetterSQLite3Database,
  organizationId: UuidV7,
  productId: UuidV7,
): ProductSaleRuleValues {
  return saleRuleValuesOf(readSaleRulesSync(db, organizationId, [productId]).get(productId));
}
