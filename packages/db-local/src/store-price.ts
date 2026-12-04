import type { Money, UuidV7 } from '@mezon/domain';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { storeProductOverrides } from './schema/index.js';

export type StoreOverrideRow = typeof storeProductOverrides.$inferSelect;

/** Live branch overrides keyed by `product:<id>` and `variant:<id>`. */
export interface StoreOverrides {
  readonly byProduct: ReadonlyMap<UuidV7, StoreOverrideRow>;
  readonly byVariant: ReadonlyMap<UuidV7, StoreOverrideRow>;
}

export const NO_STORE_OVERRIDES: StoreOverrides = { byProduct: new Map(), byVariant: new Map() };

/**
 * The branch's own prices and availability for the given products (all products when
 * `productIds` is undefined). Without a branch there are no overrides.
 */
export function readStoreOverridesSync(
  db: BetterSQLite3Database,
  organizationId: UuidV7,
  storeId: UuidV7 | null | undefined,
  productIds?: readonly UuidV7[],
): StoreOverrides {
  if (storeId === null || storeId === undefined) return NO_STORE_OVERRIDES;
  if (productIds !== undefined && productIds.length === 0) return NO_STORE_OVERRIDES;
  const conds = [
    eq(storeProductOverrides.organizationId, organizationId),
    eq(storeProductOverrides.targetStoreId, storeId),
    isNull(storeProductOverrides.deletedAtMs),
  ];
  if (productIds !== undefined) {
    conds.push(inArray(storeProductOverrides.productId, [...new Set(productIds)]));
  }
  const rows = db
    .select()
    .from(storeProductOverrides)
    .where(and(...conds))
    .all();
  const byProduct = new Map<UuidV7, StoreOverrideRow>();
  const byVariant = new Map<UuidV7, StoreOverrideRow>();
  for (const r of rows) {
    if (r.variantId === null) byProduct.set(r.productId, r);
    else byVariant.set(r.variantId, r);
  }
  return { byProduct, byVariant };
}

/**
 * Price at the branch. Order: the branch's variant price, the variant's own price, the branch's
 * product price, the product price.
 */
export function effectiveStorePrice(
  overrides: StoreOverrides,
  product: { readonly id: UuidV7; readonly salePrice: Money },
  variant?: { readonly id: UuidV7; readonly salePrice: Money | null } | null,
): Money {
  const productPrice = overrides.byProduct.get(product.id)?.salePrice ?? product.salePrice;
  if (variant === undefined || variant === null) return productPrice;
  return overrides.byVariant.get(variant.id)?.salePrice ?? variant.salePrice ?? productPrice;
}

/** Whether the product (or variant) is on sale at the branch; true without an override. */
export function isAvailableAtStore(
  overrides: StoreOverrides,
  productId: UuidV7,
  variantId?: UuidV7 | null,
): boolean {
  if (overrides.byProduct.get(productId)?.isAvailable === false) return false;
  if (variantId && overrides.byVariant.get(variantId)?.isAvailable === false) return false;
  return true;
}
