import {
  BARCODE_FORMATS,
  DomainError,
  PRODUCT_UNITS,
  canonicalizeVariantAttributes,
  normalizeCatalogDisplayName,
  normalizeCatalogSku,
  normalizeFiscalCode,
  normalizePriceChangeReason,
} from '@mezon/domain';
import { z } from 'zod';
import { BigIntStringSchema, UuidV7Schema } from './auth.js';

export const ProductUnitSchema = z.enum(PRODUCT_UNITS);
export const BarcodeFormatSchema = z.enum(BARCODE_FORMATS);

export const VatRateBpSchema = z.number().int().min(0).max(10_000);

export const ProductNameSchema = z.string().transform((val, ctx): string => {
  try {
    return normalizeCatalogDisplayName(val, 'Product name', 200);
  } catch (err) {
    ctx.addIssue({
      code: 'custom',
      message: err instanceof DomainError ? err.message : 'Invalid product name',
    });
    return z.NEVER;
  }
});

export const CategoryNameSchema = z.string().transform((val, ctx): string => {
  try {
    return normalizeCatalogDisplayName(val, 'Category name', 120);
  } catch (err) {
    ctx.addIssue({
      code: 'custom',
      message: err instanceof DomainError ? err.message : 'Invalid category name',
    });
    return z.NEVER;
  }
});

export const VariantNameSchema = z.string().transform((val, ctx): string => {
  try {
    return normalizeCatalogDisplayName(val, 'Variant name', 120);
  } catch (err) {
    ctx.addIssue({
      code: 'custom',
      message: err instanceof DomainError ? err.message : 'Invalid variant name',
    });
    return z.NEVER;
  }
});

export const CatalogSkuSchema = z
  .string()
  .nullable()
  .transform((val, ctx): string | null => {
    try {
      return normalizeCatalogSku(val);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof DomainError ? err.message : 'Invalid SKU',
      });
      return z.NEVER;
    }
  });

export const MxikSchema = z
  .string()
  .nullable()
  .transform((val, ctx): string | null => {
    try {
      return normalizeFiscalCode(val, 'MXIK');
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof DomainError ? err.message : 'Invalid MXIK code',
      });
      return z.NEVER;
    }
  });

export const PackageCodeSchema = z
  .string()
  .nullable()
  .transform((val, ctx): string | null => {
    try {
      return normalizeFiscalCode(val, 'Package code');
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof DomainError ? err.message : 'Invalid package code',
      });
      return z.NEVER;
    }
  });

export const PriceChangeReasonSchema = z
  .string()
  .nullable()
  .transform((val, ctx): string | null => {
    try {
      return normalizePriceChangeReason(val);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof DomainError ? err.message : 'Invalid reason',
      });
      return z.NEVER;
    }
  });

export const VariantAttributesInputSchema = z
  .record(z.string(), z.string())
  .transform((val, ctx): Readonly<Record<string, string>> => {
    try {
      return canonicalizeVariantAttributes(val).attributes;
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        message: err instanceof DomainError ? err.message : 'Invalid variant attributes',
      });
      return z.NEVER;
    }
  });

// --- Categories ---

export const CategoryIdParamsSchema = z.strictObject({
  id: UuidV7Schema,
});
export type CategoryIdParamsDto = z.infer<typeof CategoryIdParamsSchema>;

export const CategorySummarySchema = z.strictObject({
  id: UuidV7Schema,
  organizationId: UuidV7Schema,
  name: z.string(),
  parentId: UuidV7Schema.nullable(),
  sortOrder: z.number().int(),
  createdAtMs: BigIntStringSchema,
  updatedAtMs: BigIntStringSchema,
});
export type CategorySummaryDto = z.infer<typeof CategorySummarySchema>;

export const ListCategoriesResponseSchema = z.strictObject({
  categories: z.array(CategorySummarySchema),
});
export type ListCategoriesResponseDto = z.infer<typeof ListCategoriesResponseSchema>;

export const CategoryResponseSchema = z.strictObject({
  category: CategorySummarySchema,
});
export type CategoryResponseDto = z.infer<typeof CategoryResponseSchema>;

export const CreateCategoryRequestSchema = z.strictObject({
  name: CategoryNameSchema,
  parentId: UuidV7Schema.nullable().optional(),
  sortOrder: z.number().int().min(-1_000_000).max(1_000_000).optional(),
});
export type CreateCategoryRequestDto = z.infer<typeof CreateCategoryRequestSchema>;

export const UpdateCategoryRequestSchema = z
  .strictObject({
    name: CategoryNameSchema.optional(),
    parentId: UuidV7Schema.nullable().optional(),
    sortOrder: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined || data.parentId !== undefined || data.sortOrder !== undefined,
    { message: 'At least one field must be provided for update' },
  );
export type UpdateCategoryRequestDto = z.infer<typeof UpdateCategoryRequestSchema>;

export const DeleteCategoryResponseSchema = z.strictObject({
  deleted: z.literal(true),
  id: UuidV7Schema,
});
export type DeleteCategoryResponseDto = z.infer<typeof DeleteCategoryResponseSchema>;

// --- Barcodes ---

export const BarcodeInputSchema = z.strictObject({
  barcode: z.string().min(1).max(128),
  format: BarcodeFormatSchema.optional(),
});
export type BarcodeInputDto = z.infer<typeof BarcodeInputSchema>;

export const CreateBarcodeRequestSchema = z.strictObject({
  barcode: z.string().min(1).max(128),
  format: BarcodeFormatSchema.optional(),
  variantId: UuidV7Schema.nullable().optional(),
});
export type CreateBarcodeRequestDto = z.infer<typeof CreateBarcodeRequestSchema>;

export const ProductBarcodeSummarySchema = z.strictObject({
  id: UuidV7Schema,
  organizationId: UuidV7Schema,
  productId: UuidV7Schema,
  variantId: UuidV7Schema.nullable(),
  barcode: z.string(),
  format: BarcodeFormatSchema,
  createdAtMs: BigIntStringSchema,
  updatedAtMs: BigIntStringSchema,
});
export type ProductBarcodeSummaryDto = z.infer<typeof ProductBarcodeSummarySchema>;

export const BarcodeResponseSchema = z.strictObject({
  barcode: ProductBarcodeSummarySchema,
});
export type BarcodeResponseDto = z.infer<typeof BarcodeResponseSchema>;

export const DeleteBarcodeResponseSchema = z.strictObject({
  deleted: z.literal(true),
  id: UuidV7Schema,
});
export type DeleteBarcodeResponseDto = z.infer<typeof DeleteBarcodeResponseSchema>;

export const ProductBarcodeParamsSchema = z.strictObject({
  id: UuidV7Schema,
  barcodeId: UuidV7Schema,
});
export type ProductBarcodeParamsDto = z.infer<typeof ProductBarcodeParamsSchema>;

// --- Variants ---

export const ProductVariantSummarySchema = z.strictObject({
  id: UuidV7Schema,
  organizationId: UuidV7Schema,
  productId: UuidV7Schema,
  name: z.string(),
  sku: z.string().nullable(),
  attributes: z.record(z.string(), z.string()),
  salePrice: BigIntStringSchema.nullable(),
  effectiveSalePrice: BigIntStringSchema,
  createdAtMs: BigIntStringSchema,
  updatedAtMs: BigIntStringSchema,
});
export type ProductVariantSummaryDto = z.infer<typeof ProductVariantSummarySchema>;

export const CreateVariantRequestSchema = z.strictObject({
  name: VariantNameSchema,
  sku: CatalogSkuSchema.optional(),
  attributes: VariantAttributesInputSchema.optional(),
  salePrice: BigIntStringSchema.nullable().optional(),
  reason: PriceChangeReasonSchema.optional(),
});
export type CreateVariantRequestDto = z.infer<typeof CreateVariantRequestSchema>;

export const UpdateVariantRequestSchema = z
  .strictObject({
    name: VariantNameSchema.optional(),
    sku: CatalogSkuSchema.optional(),
    attributes: VariantAttributesInputSchema.optional(),
    salePrice: BigIntStringSchema.nullable().optional(),
    reason: PriceChangeReasonSchema.optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.sku !== undefined ||
      data.attributes !== undefined ||
      data.salePrice !== undefined,
    { message: 'At least one field must be provided for update' },
  );
export type UpdateVariantRequestDto = z.infer<typeof UpdateVariantRequestSchema>;

export const VariantResponseSchema = z.strictObject({
  variant: ProductVariantSummarySchema,
});
export type VariantResponseDto = z.infer<typeof VariantResponseSchema>;

export const DeleteVariantResponseSchema = z.strictObject({
  deleted: z.literal(true),
  id: UuidV7Schema,
});
export type DeleteVariantResponseDto = z.infer<typeof DeleteVariantResponseSchema>;

export const ProductVariantParamsSchema = z.strictObject({
  id: UuidV7Schema,
  variantId: UuidV7Schema,
});
export type ProductVariantParamsDto = z.infer<typeof ProductVariantParamsSchema>;

// --- Products ---

export const ProductIdParamsSchema = z.strictObject({
  id: UuidV7Schema,
});
export type ProductIdParamsDto = z.infer<typeof ProductIdParamsSchema>;

export const ProductSummarySchema = z.strictObject({
  id: UuidV7Schema,
  organizationId: UuidV7Schema,
  categoryId: UuidV7Schema.nullable(),
  sku: z.string().nullable(),
  name: z.string(),
  unit: ProductUnitSchema,
  unlimited: z.boolean(),
  minStock: BigIntStringSchema.nullable(),
  hasVariants: z.boolean(),
  trackBatches: z.boolean(),
  salePrice: BigIntStringSchema,
  mxik: z.string().nullable(),
  packageCode: z.string().nullable(),
  vatRateBp: VatRateBpSchema,
  createdAtMs: BigIntStringSchema,
  updatedAtMs: BigIntStringSchema,
});
export type ProductSummaryDto = z.infer<typeof ProductSummarySchema>;

export const ProductResponseSchema = z.strictObject({
  product: ProductSummarySchema,
});
export type ProductResponseDto = z.infer<typeof ProductResponseSchema>;

export const ProductDetailResponseSchema = z.strictObject({
  product: ProductSummarySchema,
  variants: z.array(ProductVariantSummarySchema),
  barcodes: z.array(ProductBarcodeSummarySchema),
});
export type ProductDetailResponseDto = z.infer<typeof ProductDetailResponseSchema>;

export const CreateProductRequestSchema = z.strictObject({
  categoryId: UuidV7Schema.nullable().optional(),
  sku: CatalogSkuSchema.optional(),
  name: ProductNameSchema,
  unit: ProductUnitSchema,
  unlimited: z.boolean().optional(),
  minStock: BigIntStringSchema.nullable().optional(),
  hasVariants: z.boolean().optional(),
  trackBatches: z.boolean().optional(),
  salePrice: BigIntStringSchema,
  mxik: MxikSchema.optional(),
  packageCode: PackageCodeSchema.optional(),
  vatRateBp: VatRateBpSchema.optional(),
  barcodes: z.array(BarcodeInputSchema).max(20).optional(),
  priceChangeReason: PriceChangeReasonSchema.optional(),
});
export type CreateProductRequestDto = z.infer<typeof CreateProductRequestSchema>;

export const UpdateProductRequestSchema = z
  .strictObject({
    categoryId: UuidV7Schema.nullable().optional(),
    sku: CatalogSkuSchema.optional(),
    name: ProductNameSchema.optional(),
    unit: ProductUnitSchema.optional(),
    unlimited: z.boolean().optional(),
    minStock: BigIntStringSchema.nullable().optional(),
    hasVariants: z.boolean().optional(),
    trackBatches: z.boolean().optional(),
    salePrice: BigIntStringSchema.optional(),
    mxik: MxikSchema.optional(),
    packageCode: PackageCodeSchema.optional(),
    vatRateBp: VatRateBpSchema.optional(),
    priceChangeReason: PriceChangeReasonSchema.optional(),
  })
  .refine(
    (data) =>
      data.categoryId !== undefined ||
      data.sku !== undefined ||
      data.name !== undefined ||
      data.unit !== undefined ||
      data.unlimited !== undefined ||
      data.minStock !== undefined ||
      data.hasVariants !== undefined ||
      data.trackBatches !== undefined ||
      data.salePrice !== undefined ||
      data.mxik !== undefined ||
      data.packageCode !== undefined ||
      data.vatRateBp !== undefined,
    { message: 'At least one field must be provided for update' },
  );
export type UpdateProductRequestDto = z.infer<typeof UpdateProductRequestSchema>;

export const ListProductsQuerySchema = z.strictObject({
  q: z.string().max(256).optional(),
  categoryId: UuidV7Schema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
  /** T3.1: only active products with no MXIK (query string `true`/`false`). */
  missingMxik: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  /** C20: only this store's starred products. */
  favoritesOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type ListProductsQueryDto = z.infer<typeof ListProductsQuerySchema>;

export const ListProductsResponseSchema = z.strictObject({
  products: z.array(ProductSummarySchema),
  total: z.number().int().min(0),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
});
export type ListProductsResponseDto = z.infer<typeof ListProductsResponseSchema>;

export const DeleteProductResponseSchema = z.strictObject({
  deleted: z.literal(true),
  id: UuidV7Schema,
});
export type DeleteProductResponseDto = z.infer<typeof DeleteProductResponseSchema>;

// --- Price changes ---

export const PriceChangeSummarySchema = z.strictObject({
  id: UuidV7Schema,
  organizationId: UuidV7Schema,
  productId: UuidV7Schema,
  variantId: UuidV7Schema.nullable(),
  oldPrice: BigIntStringSchema.nullable(),
  newPrice: BigIntStringSchema,
  changedByUserId: UuidV7Schema,
  reason: z.string().nullable(),
  createdAtMs: BigIntStringSchema,
});
export type PriceChangeSummaryDto = z.infer<typeof PriceChangeSummarySchema>;

export const ListPriceChangesResponseSchema = z.strictObject({
  priceChanges: z.array(PriceChangeSummarySchema),
});
export type ListPriceChangesResponseDto = z.infer<typeof ListPriceChangesResponseSchema>;

// --- Barcode Scan ---

export const ScanBarcodeQuerySchema = z.strictObject({
  code: z.string().min(1).max(128),
});
export type ScanBarcodeQueryDto = z.infer<typeof ScanBarcodeQuerySchema>;

export const ScanBarcodeResponseSchema = z.strictObject({
  product: ProductSummarySchema,
  variant: ProductVariantSummarySchema.nullable(),
  barcode: ProductBarcodeSummarySchema,
  quantity: BigIntStringSchema.nullable(),
});
export type ScanBarcodeResponseDto = z.infer<typeof ScanBarcodeResponseSchema>;

// ---------------------------------------------------------------------------
// Branch prices and availability (store_product_overrides)
// ---------------------------------------------------------------------------

/** A branch's own price (tiyin, null = organization price) and online availability. */
export const StoreOverrideSchema = z.strictObject({
  id: UuidV7Schema,
  storeId: UuidV7Schema,
  productId: UuidV7Schema,
  variantId: UuidV7Schema.nullable(),
  salePrice: BigIntStringSchema.nullable(),
  isAvailable: z.boolean(),
});
export type StoreOverrideDto = z.infer<typeof StoreOverrideSchema>;

export const ListStoreOverridesResponseSchema = z.strictObject({
  overrides: z.array(StoreOverrideSchema),
});
export type ListStoreOverridesResponseDto = z.infer<typeof ListStoreOverridesResponseSchema>;

/** Price null + available true removes the branch's override (organization values apply). */
export const SetStoreOverrideRequestSchema = z.strictObject({
  variantId: UuidV7Schema.nullable().optional(),
  salePrice: BigIntStringSchema.nullable(),
  isAvailable: z.boolean(),
});
export type SetStoreOverrideRequestDto = z.infer<typeof SetStoreOverrideRequestSchema>;

export const SetStoreOverrideResponseSchema = z.strictObject({
  override: StoreOverrideSchema.nullable(),
});
export type SetStoreOverrideResponseDto = z.infer<typeof SetStoreOverrideResponseSchema>;

// ---------------------------------------------------------------------------
// Product sale rules (product_sale_rules)
// ---------------------------------------------------------------------------

/**
 * A product's sale rules. Quantities are milli-units as strings (1000 = 1 unit). All defaults
 * (null / false / true for the two "allowed" flags) mean no restriction.
 */
export const SaleRulesValuesSchema = z.strictObject({
  minAge: z.number().int().min(1).max(99).nullable(),
  prescriptionRequired: z.boolean(),
  onlineSaleAllowed: z.boolean(),
  deliveryAllowed: z.boolean(),
  qtyStep: BigIntStringSchema.nullable(),
  minQty: BigIntStringSchema.nullable(),
  approxWeight: z.boolean(),
  markingRequired: z.boolean(),
  licenceKind: z.string().trim().min(1).max(40).nullable(),
});
export type SaleRulesValuesDto = z.infer<typeof SaleRulesValuesSchema>;

export const ProductSaleRulesSchema = SaleRulesValuesSchema.extend({ productId: UuidV7Schema });
export type ProductSaleRulesDto = z.infer<typeof ProductSaleRulesSchema>;

export const ListSaleRulesResponseSchema = z.strictObject({
  rules: z.array(ProductSaleRulesSchema),
});
export type ListSaleRulesResponseDto = z.infer<typeof ListSaleRulesResponseSchema>;

export const SetSaleRulesResponseSchema = z.strictObject({ rules: ProductSaleRulesSchema });
export type SetSaleRulesResponseDto = z.infer<typeof SetSaleRulesResponseSchema>;

// ---------------------------------------------------------------------------
// C20: wholesale price tiers and favourite products
// ---------------------------------------------------------------------------

/** Quantity in milli-units (1 dona = "1000"), price in tiyin. */
export const PriceTierSchema = z.strictObject({
  id: UuidV7Schema,
  productId: UuidV7Schema,
  minQty: BigIntStringSchema,
  unitPrice: BigIntStringSchema,
});
export type PriceTierDto = z.infer<typeof PriceTierSchema>;

export const PriceTierInputSchema = z.strictObject({
  minQty: BigIntStringSchema,
  unitPrice: BigIntStringSchema,
});
export type PriceTierInputDto = z.infer<typeof PriceTierInputSchema>;

export const ReplacePriceTiersRequestSchema = z.strictObject({
  tiers: z.array(PriceTierInputSchema).max(5),
});
export type ReplacePriceTiersRequestDto = z.infer<typeof ReplacePriceTiersRequestSchema>;

export const ListPriceTiersQuerySchema = z.strictObject({
  /** Comma-separated product ids; absent = every product. */
  productIds: z
    .string()
    .max(200 * 37)
    .transform((v) => v.split(',').filter((x) => x.length > 0))
    .pipe(z.array(UuidV7Schema).max(200))
    .optional(),
});
export type ListPriceTiersQueryDto = z.infer<typeof ListPriceTiersQuerySchema>;

export const ListPriceTiersResponseSchema = z.strictObject({
  tiers: z.array(PriceTierSchema),
});
export type ListPriceTiersResponseDto = z.infer<typeof ListPriceTiersResponseSchema>;

export const FavoriteProductsResponseSchema = z.strictObject({
  productIds: z.array(UuidV7Schema),
});
export type FavoriteProductsResponseDto = z.infer<typeof FavoriteProductsResponseSchema>;

export const SetFavoriteRequestSchema = z.strictObject({
  favorite: z.boolean(),
});
export type SetFavoriteRequestDto = z.infer<typeof SetFavoriteRequestSchema>;

// ---------------------------------------------------------------------------
// C21: product photos
// ---------------------------------------------------------------------------

export const ProductImageMimeSchema = z.enum(['image/jpeg', 'image/webp', 'image/png']);

export const SetProductImageRequestSchema = z.strictObject({
  mime: ProductImageMimeSchema,
  /** Base64 body, at most 160 KB decoded (the till resizes before upload). */
  dataBase64: z.string().min(16).max(220_000),
});
export type SetProductImageRequestDto = z.infer<typeof SetProductImageRequestSchema>;

/** C21: photo as JSON (the tills' fetch path works for JSON on every platform, incl. the phone). */
export const ProductImageDataResponseSchema = z.strictObject({
  productId: UuidV7Schema,
  mime: ProductImageMimeSchema,
  dataBase64: z.string(),
  updatedAtMs: BigIntStringSchema,
});
export type ProductImageDataResponseDto = z.infer<typeof ProductImageDataResponseSchema>;

export const ProductImageStampSchema = z.strictObject({
  productId: UuidV7Schema,
  updatedAtMs: BigIntStringSchema,
});
export type ProductImageStampDto = z.infer<typeof ProductImageStampSchema>;

export const ProductImageStampsResponseSchema = z.strictObject({
  images: z.array(ProductImageStampSchema),
});
export type ProductImageStampsResponseDto = z.infer<typeof ProductImageStampsResponseSchema>;
