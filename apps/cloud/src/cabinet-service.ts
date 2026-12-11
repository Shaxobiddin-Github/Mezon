import {
  type CabinetActor,
  type CloudCabinetStore,
  type CloudCommand,
  type CloudEventWriter,
  type SyncRowPayload,
  cabinetAttributionUserCommand,
  categoryCreateCommand,
  priceChangeCommands,
  productCreateCommands,
  productDeleteCommands,
} from '@mezon/db-cloud';
import {
  DomainError,
  type ProductSaleRuleValues,
  type UnixMs,
  type UuidV7,
  isUnrestricted,
  normalizeCatalogDisplayName,
  normalizeCatalogSearchText,
  normalizeCatalogSku,
  parseProductUnit,
  parseUuidV7,
  prepareBarcodeForStorage,
} from '@mezon/domain';

/** Fields of a product the cabinet form sends (create: all but optional ones; update: any). */
export interface CabinetProductInput {
  readonly name?: string;
  readonly unit?: string;
  readonly priceTiyin?: bigint;
  readonly sku?: string | null;
  /** Existing category id, or null for none. */
  readonly categoryId?: UuidV7 | null;
  /** Name of a category to use, created when it does not exist yet (wins over categoryId). */
  readonly categoryName?: string;
  readonly unlimited?: boolean;
  /** Create only: barcodes to register (at most 10). */
  readonly barcodes?: readonly string[];
}

/** Domain validation errors become the cabinet's 400 answer. */
function domain<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof DomainError) throw new CabinetWriteError('VALIDATION', err.message);
    throw err;
  }
}

export type CabinetWriteErrorCode =
  'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION' | 'REJECTED' | 'CONFLICT';

export class CabinetWriteError extends Error {
  constructor(
    readonly code: CabinetWriteErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CabinetWriteError';
  }
}

/** C21/C29: largest product photo (decoded bytes), same as the hub. */
export const MAX_PRODUCT_IMAGE_BYTES = 160_000;

const IMAGE_MAGIC: Readonly<Record<string, (b: Buffer) => boolean>> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b[0] === 0x89 && b.subarray(1, 4).toString('latin1') === 'PNG',
  'image/webp': (b) =>
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP',
};

/** C29: checks a photo the way the hub does (type, base64, size, magic bytes); returns its size. */
export function checkProductImage(mime: string, dataBase64: string): number {
  const check = IMAGE_MAGIC[mime];
  if (check === undefined) {
    throw new CabinetWriteError('VALIDATION', 'Photo must be JPEG, PNG or WebP');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
    throw new CabinetWriteError('VALIDATION', 'Photo data is not valid base64');
  }
  const bytes = Buffer.from(dataBase64, 'base64');
  if (bytes.length < 12 || bytes.length > MAX_PRODUCT_IMAGE_BYTES || !check(bytes)) {
    throw new CabinetWriteError('VALIDATION', 'Photo is too large or not an image');
  }
  return bytes.length;
}

type SyncRow = Record<string, string | number | boolean | null>;

export interface BranchOverrideView {
  readonly id: string;
  readonly storeId: string;
  readonly variantId: string | null;
  readonly salePrice: string | null;
  readonly isAvailable: boolean;
}

export interface BranchPricesView {
  readonly productId: string;
  readonly salePrice: string;
  readonly variants: readonly {
    readonly id: string;
    readonly name: string;
    readonly salePrice: string | null;
  }[];
  readonly overrides: readonly BranchOverrideView[];
}

/** A product's sale rules as the cabinet edits them (quantities in milli-units as strings). */
export interface SaleRulesView {
  readonly productId: string;
  readonly minAge: number | null;
  readonly prescriptionRequired: boolean;
  readonly onlineSaleAllowed: boolean;
  readonly deliveryAllowed: boolean;
  readonly qtyStep: string | null;
  readonly minQty: string | null;
  readonly approxWeight: boolean;
  readonly markingRequired: boolean;
  readonly licenceKind: string | null;
}

function toSaleRulesView(productId: string, r: SyncRow | null): SaleRulesView {
  const v = r === null ? null : r;
  const str = (x: string | number | boolean | null | undefined) =>
    x === null || x === undefined ? null : String(x);
  return {
    productId,
    minAge: v?.minAge === null || v?.minAge === undefined ? null : Number(v.minAge),
    prescriptionRequired: v?.prescriptionRequired === true,
    onlineSaleAllowed: v === null ? true : v.onlineSaleAllowed !== false,
    deliveryAllowed: v === null ? true : v.deliveryAllowed !== false,
    qtyStep: str(v?.qtyStep),
    minQty: str(v?.minQty),
    approxWeight: v?.approxWeight === true,
    markingRequired: v?.markingRequired === true,
    licenceKind: str(v?.licenceKind),
  };
}

/** Stock of one product (or variant) at a branch without a kassa, as the cabinet shows it. */
export interface BranchStockItemView {
  readonly productId: string;
  readonly variantId: string | null;
  readonly name: string;
  readonly variantName: string | null;
  readonly unit: string;
  readonly trackBatches: boolean;
  /** Milli-units as a decimal string. */
  readonly qty: string;
  /** Average cost of one unit (tiyin), null when nothing is in stock. */
  readonly avgCost: string | null;
}

export interface BranchStockMoveView {
  readonly id: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly name: string;
  readonly unit: string;
  readonly qty: string;
  readonly cost: string;
  readonly reason: string;
  readonly sourceType: string;
  readonly note: string | null;
  readonly createdAtMs: string;
}

export interface BranchStockView {
  readonly storeId: string;
  /** A kassa is paired: stock is kept there, the cabinet only shows it. */
  readonly hasKassa: boolean;
  readonly items: readonly BranchStockItemView[];
  readonly moves: readonly BranchStockMoveView[];
}

export const STOCK_RECEIVE_REASONS = ['purchase', 'initial', 'return', 'adjustment'] as const;
export const STOCK_WRITEOFF_REASONS = [
  'damaged',
  'broken',
  'lost',
  'personal',
  'supplier_return',
  'adjustment',
] as const;

export interface StockMoveLineInput {
  readonly productId: UuidV7;
  readonly variantId: UuidV7 | null;
  /** Milli-units, positive. */
  readonly qtyMilli: bigint;
  /** Receive only: cost of one unit in tiyin. */
  readonly unitCostTiyin?: bigint;
}

interface StockMoveWrite {
  readonly productId: UuidV7;
  readonly variantId: UuidV7 | null;
  readonly qtyDelta: bigint;
  readonly costDelta: bigint;
  readonly reason: string;
  readonly sourceType: string;
  readonly sourceId: UuidV7;
  readonly userId: UuidV7;
  readonly note: string | null;
}

/** The cost share of `qty` out of a stock of `stockQty` worth `stockCost` (never below zero). */
function costShare(stockQty: bigint, stockCost: bigint, qty: bigint): bigint {
  if (stockQty <= 0n || stockCost <= 0n) return 0n;
  if (qty >= stockQty) return stockCost;
  return (stockCost * qty + stockQty / 2n) / stockQty;
}

function toBranchOverride(r: SyncRow): BranchOverrideView {
  return {
    id: String(r.id),
    storeId: String(r.targetStoreId),
    variantId: r.variantId === null || r.variantId === undefined ? null : String(r.variantId),
    salePrice: r.salePrice === null || r.salePrice === undefined ? null : String(r.salePrice),
    isAvailable: r.isAvailable === true,
  };
}

/** Upper bound for a price in tiyin (10 billion so'm): a typo guard, not a business rule. */
export const MAX_PRICE_TIYIN = 1_000_000_000_000n;

/**
 * T2.7b — changes made in the business cabinet. Nothing is written to the cloud tables directly:
 * every change is an ordinary sync event through `CloudEventWriter` (same validation as a hub
 * push), so every hub of the organization receives it by the normal pull and last-writer-wins
 * holds everywhere.
 *
 * Who did it: the price-change fact names a hub `users` row. A cabinet login linked to a hub user
 * (`cloud_users.hub_user_id`) is that user. Otherwise the cabinet login gets its own attribution
 * row, created once: `is_active = false` and no PIN (credentials are hub-local), so it can never
 * sign in at a kassa — it only names who changed what.
 */
export class CloudCabinetService {
  constructor(
    private readonly o: {
      readonly store: CloudCabinetStore;
      readonly writer: CloudEventWriter;
      readonly idGen: { nextId(): UuidV7 };
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  private async actor(org: UuidV7, cloudUserId: UuidV7): Promise<CabinetActor> {
    const actor = await this.o.store.getActor(org, cloudUserId);
    if (actor === null) {
      throw new CabinetWriteError('FORBIDDEN', 'Only an active owner or manager can do this');
    }
    return actor;
  }

  /** The hub user id that names this cabinet user, plus the command creating it if needed. */
  private async attribution(
    org: UuidV7,
    actor: CabinetActor,
    nowMs: UnixMs,
  ): Promise<{ readonly userId: UuidV7; readonly commands: CloudCommand[] }> {
    if (actor.hubUserId !== null) return { userId: actor.hubUserId, commands: [] };
    const userId = actor.cloudUserId;
    if ((await this.o.store.loadOrgRow(org, 'users', userId)) !== null) {
      return { userId, commands: [] };
    }
    return {
      userId,
      commands: [
        cabinetAttributionUserCommand({
          organizationId: org,
          cloudUserId: userId,
          username: actor.username,
          role: actor.role,
          nowMs,
        }),
      ],
    };
  }

  private async write(org: UuidV7, commands: CloudCommand[], nowMs: UnixMs): Promise<void> {
    const res = await this.o.writer.write({ organizationId: org, nowMs, commands });
    const bad = res.results.find((r) => r.status !== 'accepted' && r.status !== 'duplicate');
    if (bad) {
      throw new CabinetWriteError(
        'REJECTED',
        `Change was not accepted (${bad.status}${bad.reason ? `: ${bad.reason}` : ''})`,
      );
    }
  }

  /** Sale price of a product, recorded in the price history with who and when. */
  async changeProductPrice(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly productId: UuidV7;
    readonly newPriceTiyin: bigint;
    readonly reason: string | null;
  }): Promise<{ readonly changed: boolean; readonly oldPrice: string | null }> {
    if (p.newPriceTiyin < 0n || p.newPriceTiyin > MAX_PRICE_TIYIN) {
      throw new CabinetWriteError('VALIDATION', 'Price is out of range');
    }
    const org = p.organizationId;
    const actor = await this.actor(org, p.cloudUserId);
    const product = await this.o.store.loadOrgRow(org, 'products', p.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    if (product.hasVariants === true) {
      throw new CabinetWriteError(
        'VALIDATION',
        'This product has variants: change variant prices at the kassa',
      );
    }
    const oldPrice = product.salePrice === null ? null : String(product.salePrice);
    const newPrice = p.newPriceTiyin.toString();
    if (oldPrice === newPrice) return { changed: false, oldPrice };

    const nowMs = this.o.clock.nowMs();
    const who = await this.attribution(org, actor, nowMs);
    const commands: CloudCommand[] = [
      ...who.commands,
      ...priceChangeCommands({
        organizationId: org,
        product,
        newPriceTiyin: p.newPriceTiyin,
        changedByUserId: who.userId,
        reason: p.reason,
        priceChangeId: this.o.idGen.nextId(),
        nowMs,
      }),
    ];
    await this.write(org, commands, nowMs);
    return { changed: true, oldPrice };
  }

  /** The category id to use, plus the command creating it when it is new. */
  private async resolveCategory(
    org: UuidV7,
    input: CabinetProductInput,
    current: UuidV7 | null,
    nowMs: UnixMs,
  ): Promise<{ readonly id: UuidV7 | null; readonly commands: CloudCommand[] }> {
    if (input.categoryName !== undefined) {
      const raw = input.categoryName.trim();
      if (raw.length === 0) return { id: null, commands: [] };
      const name = domain(() => normalizeCatalogDisplayName(raw, 'Category name', 120));
      const nameSearch = normalizeCatalogSearchText(name);
      const found = await this.o.store.findRootCategoryId(org, nameSearch);
      if (found !== null) return { id: found, commands: [] };
      const id = this.o.idGen.nextId();
      return {
        id,
        commands: [
          categoryCreateCommand({ organizationId: org, categoryId: id, name, nameSearch, nowMs }),
        ],
      };
    }
    if (input.categoryId === undefined) return { id: current, commands: [] };
    if (input.categoryId === null) return { id: null, commands: [] };
    if ((await this.o.store.loadOrgRow(org, 'categories', input.categoryId)) === null) {
      throw new CabinetWriteError('VALIDATION', 'Category not found');
    }
    return { id: input.categoryId, commands: [] };
  }

  private checkPrice(price: bigint): void {
    if (price < 0n || price > MAX_PRICE_TIYIN) {
      throw new CabinetWriteError('VALIDATION', 'Price is out of range');
    }
  }

  /**
   * A new product made in the cabinet, for a business without a kassa (or one that prefers the
   * cabinet). It is written as the same sync events a kassa writes, so a kassa connected later
   * receives it by the normal pull.
   */
  async createProduct(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly input: CabinetProductInput;
  }): Promise<{ readonly productId: UuidV7 }> {
    const org = p.organizationId;
    const input = p.input;
    if (input.name === undefined || input.unit === undefined || input.priceTiyin === undefined) {
      throw new CabinetWriteError('VALIDATION', 'Name, unit and price are required');
    }
    const name = domain(() => normalizeCatalogDisplayName(input.name!, 'Product name', 200));
    const unit = domain(() => parseProductUnit(input.unit));
    this.checkPrice(input.priceTiyin);
    const sku = domain(() => normalizeCatalogSku(input.sku === '' ? null : input.sku));
    const rawBarcodes = (input.barcodes ?? []).map((b) => b.trim()).filter((b) => b.length > 0);
    if (rawBarcodes.length > 10) throw new CabinetWriteError('VALIDATION', 'Too many barcodes');
    const barcodes = domain(() => rawBarcodes.map((b) => prepareBarcodeForStorage(b)));
    if (new Set(barcodes.map((b) => b.barcode)).size !== barcodes.length) {
      throw new CabinetWriteError('VALIDATION', 'Duplicate barcode');
    }
    const actor = await this.actor(org, p.cloudUserId);
    if (sku !== null && (await this.o.store.isSkuTaken(org, sku, null))) {
      throw new CabinetWriteError('REJECTED', 'SKU is already used by another product');
    }
    for (const b of barcodes) {
      if (await this.o.store.isBarcodeTaken(org, b.barcode)) {
        throw new CabinetWriteError('REJECTED', `Barcode ${b.barcode} is already registered`);
      }
    }
    const nowMs = this.o.clock.nowMs();
    const category = await this.resolveCategory(org, input, null, nowMs);
    const who = await this.attribution(org, actor, nowMs);
    const productId = this.o.idGen.nextId();
    await this.write(
      org,
      [
        ...who.commands,
        ...category.commands,
        ...productCreateCommands({
          organizationId: org,
          productId,
          categoryId: category.id,
          sku,
          skuSearch: sku === null ? null : normalizeCatalogSearchText(sku),
          name,
          nameSearch: normalizeCatalogSearchText(name),
          unit,
          // A business without a kassa does not count stock by default (dishes, services).
          unlimited: input.unlimited ?? true,
          salePriceTiyin: input.priceTiyin,
          barcodes: barcodes.map((b) => ({
            id: this.o.idGen.nextId(),
            barcode: b.barcode,
            format: b.format,
          })),
          changedByUserId: who.userId,
          priceChangeId: this.o.idGen.nextId(),
          nowMs,
        }),
      ],
      nowMs,
    );
    return { productId };
  }

  /**
   * Edits name, unit, SKU, category, stock counting and price of a product. The row is rebuilt from
   * its current state plus the change, so fields the cabinet does not show (fiscal codes, variants)
   * are kept as they are. A kassa editing the same product at the same time: last writer wins,
   * as for every catalog change.
   */
  async updateProduct(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly productId: UuidV7;
    readonly input: CabinetProductInput;
  }): Promise<{ readonly changed: boolean }> {
    const org = p.organizationId;
    const input = p.input;
    const actor = await this.actor(org, p.cloudUserId);
    const product = await this.o.store.loadOrgRow(org, 'products', p.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    const next: SyncRowPayload = { ...product };
    if (input.name !== undefined) {
      const name = domain(() => normalizeCatalogDisplayName(input.name!, 'Product name', 200));
      next.name = name;
      next.nameSearch = normalizeCatalogSearchText(name);
    }
    if (input.unit !== undefined) {
      const unit = domain(() => parseProductUnit(input.unit));
      if (unit !== product.unit && product.minStock !== null) {
        // the old minimum may not fit the new unit (whole pieces): drop it rather than fail
        next.minStock = null;
      }
      next.unit = unit;
    }
    if (input.sku !== undefined) {
      const sku = domain(() => normalizeCatalogSku(input.sku === '' ? null : input.sku));
      if (
        sku !== null &&
        sku !== product.sku &&
        (await this.o.store.isSkuTaken(org, sku, p.productId))
      ) {
        throw new CabinetWriteError('REJECTED', 'SKU is already used by another product');
      }
      next.sku = sku;
      next.skuSearch = sku === null ? null : normalizeCatalogSearchText(sku);
    }
    if (input.unlimited !== undefined) next.unlimited = input.unlimited;
    const nowMs = this.o.clock.nowMs();
    const currentCategory =
      product.categoryId === null ? null : parseUuidV7(String(product.categoryId));
    const category = await this.resolveCategory(org, input, currentCategory, nowMs);
    next.categoryId = category.id;

    let priceCommands: CloudCommand[] = [];
    let attribution: CloudCommand[] = [];
    if (input.priceTiyin !== undefined && String(input.priceTiyin) !== String(product.salePrice)) {
      this.checkPrice(input.priceTiyin);
      if (product.hasVariants === true) {
        throw new CabinetWriteError(
          'VALIDATION',
          'This product has variants: change variant prices at the kassa',
        );
      }
      const who = await this.attribution(org, actor, nowMs);
      attribution = who.commands;
      priceCommands = priceChangeCommands({
        organizationId: org,
        product: next,
        newPriceTiyin: input.priceTiyin,
        changedByUserId: who.userId,
        reason: null,
        priceChangeId: this.o.idGen.nextId(),
        nowMs,
      });
    }
    const keys = Object.keys(next).filter((k) => k !== 'updatedAtMs');
    const changed = keys.some((k) => next[k] !== product[k]) || priceCommands.length > 0;
    if (!changed) return { changed: false };
    const commands: CloudCommand[] =
      priceCommands.length > 0
        ? [...attribution, ...category.commands, ...priceCommands]
        : [
            ...category.commands,
            {
              entity: 'products',
              entityId: p.productId,
              type: 'product.updated',
              payload: { ...next, updatedAtMs: String(nowMs) },
            },
          ];
    await this.write(org, commands, nowMs);
    return { changed: true };
  }

  /** Removes a product (and its barcodes) from the catalog of every kassa and the shop window. */
  async deleteProduct(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly productId: UuidV7;
  }): Promise<void> {
    const org = p.organizationId;
    await this.actor(org, p.cloudUserId);
    const product = await this.o.store.loadOrgRow(org, 'products', p.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    if (product.hasVariants === true) {
      throw new CabinetWriteError(
        'VALIDATION',
        'This product has variants: delete it at the kassa',
      );
    }
    const nowMs = this.o.clock.nowMs();
    const barcodes = await this.o.store.loadProductBarcodeRows(org, p.productId);
    await this.write(org, productDeleteCommands({ product, barcodes, nowMs }), nowMs);
  }

  /**
   * C29: sets or replaces a product photo from the cabinet. It travels as an ordinary
   * `product_images` sync event, so every kassa of the organization shows it after its next pull.
   */
  async setProductImage(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly productId: UuidV7;
    readonly mime: string;
    readonly dataBase64: string;
  }): Promise<void> {
    const org = p.organizationId;
    await this.actor(org, p.cloudUserId);
    const byteSize = checkProductImage(p.mime, p.dataBase64);
    if ((await this.o.store.loadOrgRow(org, 'products', p.productId)) === null) {
      throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    }
    const nowMs = this.o.clock.nowMs();
    const now = String(nowMs);
    const live = await this.o.store.loadProductImageRow(org, p.productId);
    const values = { mime: p.mime, dataBase64: p.dataBase64, byteSize, updatedAtMs: now };
    let command: CloudCommand;
    if (live !== null) {
      command = {
        entity: 'product_images',
        entityId: parseUuidV7(String(live.id)),
        type: 'product_image.updated',
        payload: { ...live, ...values },
      };
    } else {
      const id = this.o.idGen.nextId();
      command = {
        entity: 'product_images',
        entityId: id,
        type: 'product_image.created',
        payload: {
          id,
          organizationId: org,
          productId: p.productId,
          deviceId: id, // replaced by the writer
          hlc: '', // replaced by the writer
          createdAtMs: now,
          deletedAtMs: null,
          ...values,
        },
      };
    }
    await this.write(org, [command], nowMs);
  }

  /** C29: removes a product photo from the cabinet (no-op when there is none). */
  async deleteProductImage(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly productId: UuidV7;
  }): Promise<void> {
    const org = p.organizationId;
    await this.actor(org, p.cloudUserId);
    const live = await this.o.store.loadProductImageRow(org, p.productId);
    if (live === null) return;
    const nowMs = this.o.clock.nowMs();
    const now = String(nowMs);
    await this.write(
      org,
      [
        {
          entity: 'product_images',
          entityId: parseUuidV7(String(live.id)),
          type: 'product_image.deleted',
          payload: { ...live, updatedAtMs: now, deletedAtMs: now },
        },
      ],
      nowMs,
    );
  }

  /** A branch's stock: every stock-kept product with quantity and average cost, plus moves. */
  async getBranchStock(p: {
    readonly organizationId: UuidV7;
    readonly storeId: UuidV7;
  }): Promise<BranchStockView> {
    const org = p.organizationId;
    if (!(await this.o.store.storeBelongs(org, p.storeId))) {
      throw new CabinetWriteError('NOT_FOUND', 'Branch not found');
    }
    const [hasKassa, items, moves] = await Promise.all([
      this.o.store.hasActiveKassa(org, p.storeId),
      this.o.store.listBranchStock(org, p.storeId),
      this.o.store.listBranchStockMoves(org, p.storeId, { limit: 50 }),
    ]);
    return {
      storeId: p.storeId,
      hasKassa,
      items: items.map((r) => ({
        productId: r.productId,
        variantId: r.variantId,
        name: r.name,
        variantName: r.variantName,
        unit: r.unit,
        trackBatches: r.trackBatches,
        qty: r.qtyMilli.toString(),
        avgCost:
          r.qtyMilli > 0n && r.costTiyin > 0n
            ? ((r.costTiyin * 1000n + r.qtyMilli / 2n) / r.qtyMilli).toString()
            : null,
      })),
      moves: moves.map((m) => ({
        id: m.id,
        productId: m.productId,
        variantId: m.variantId,
        name: m.name,
        unit: m.unit,
        qty: m.qtyMilli.toString(),
        cost: m.costTiyin.toString(),
        reason: m.reason,
        sourceType: m.sourceType,
        note: m.note,
        createdAtMs: m.createdAtMs.toString(),
      })),
    };
  }

  /**
   * Receives goods into (or writes them off from) a branch that has no kassa. Each line becomes
   * one stock move written to the branch's own sync stream, so a kassa paired later starts from
   * this stock. A branch with a kassa is refused: there the kassa keeps the stock.
   */
  async recordBranchStock(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly storeId: UuidV7;
    readonly kind: 'receive' | 'writeoff';
    readonly reason: string;
    readonly note: string | null;
    readonly lines: readonly StockMoveLineInput[];
    /** Merchant setting: a write-off may take the stock below zero. */
    readonly allowNegative?: boolean;
  }): Promise<{ readonly entryId: string; readonly moves: number }> {
    const reasons: readonly string[] =
      p.kind === 'receive' ? STOCK_RECEIVE_REASONS : STOCK_WRITEOFF_REASONS;
    if (!reasons.includes(p.reason)) {
      throw new CabinetWriteError('VALIDATION', `Reason must be one of: ${reasons.join(', ')}`);
    }
    if (p.lines.length === 0 || p.lines.length > 200) {
      throw new CabinetWriteError('VALIDATION', 'From 1 to 200 lines');
    }
    const org = p.organizationId;
    const actor = await this.actor(org, p.cloudUserId);
    await this.requireKassalessBranch(org, p.storeId);
    const nowMs = this.o.clock.nowMs();
    const entryId = this.o.idGen.nextId();
    const plan: {
      line: StockMoveLineInput;
      qtyDelta: bigint;
      costDelta: bigint;
    }[] = [];
    for (const line of p.lines) {
      await this.requireStockProduct(org, line);
      if (line.qtyMilli <= 0n || line.qtyMilli > 1_000_000_000_000n) {
        throw new CabinetWriteError('VALIDATION', 'Quantity is out of range');
      }
      if (p.kind === 'receive') {
        const unitCost = line.unitCostTiyin ?? 0n;
        if (unitCost < 0n || unitCost > MAX_PRICE_TIYIN) {
          throw new CabinetWriteError('VALIDATION', 'Cost is out of range');
        }
        plan.push({
          line,
          qtyDelta: line.qtyMilli,
          costDelta: (unitCost * line.qtyMilli + 500n) / 1000n,
        });
      } else {
        const cur = await this.o.store.branchStockOf(
          org,
          p.storeId,
          line.productId,
          line.variantId,
        );
        const already = plan
          .filter((x) => x.line.productId === line.productId && x.line.variantId === line.variantId)
          .reduce((a, x) => ({ q: a.q + x.qtyDelta, c: a.c + x.costDelta }), { q: 0n, c: 0n });
        const stockQty = cur.qtyMilli + already.q;
        const stockCost = cur.costTiyin + already.c;
        if (p.allowNegative !== true && stockQty < line.qtyMilli) {
          throw new CabinetWriteError('CONFLICT', 'Not enough stock to write off');
        }
        plan.push({
          line,
          qtyDelta: -line.qtyMilli,
          costDelta: -costShare(stockQty, stockCost, line.qtyMilli),
        });
      }
    }
    const who = await this.attribution(org, actor, nowMs);
    if (who.commands.length > 0) await this.write(org, who.commands, nowMs);
    await this.writeStockMoves(
      org,
      p.storeId,
      plan.map((x) => ({
        productId: x.line.productId,
        variantId: x.line.variantId,
        qtyDelta: x.qtyDelta,
        costDelta: x.costDelta,
        reason: p.reason,
        sourceType: 'stock_entry',
        sourceId: entryId,
        userId: who.userId,
        note: p.note,
      })),
      nowMs,
    );
    return { entryId, moves: plan.length };
  }

  /**
   * An online order of a branch without a kassa takes its goods out of stock (reason `sale`,
   * source = the order) and a cancellation after that puts them back (reason `return`). Safe to
   * call again: it compares with the moves the order already has.
   */
  async syncShopOrderStock(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly storeId: UuidV7;
    readonly orderId: UuidV7;
    /** True = the order's goods must be out of stock now; false = back in. */
    readonly taken: boolean;
    readonly lines: readonly { readonly productId: UuidV7; readonly qtyMilli: bigint }[];
  }): Promise<number> {
    const org = p.organizationId;
    if (await this.o.store.hasActiveKassa(org, p.storeId)) return 0;
    const existing = await this.o.store.listBranchStockMoves(org, p.storeId, {
      sourceId: p.orderId,
      limit: 500,
    });
    const net = new Map<string, { q: bigint; c: bigint }>();
    for (const m of existing) {
      const cur = net.get(m.productId) ?? { q: 0n, c: 0n };
      net.set(m.productId, { q: cur.q + m.qtyMilli, c: cur.c + m.costTiyin });
    }
    const nowMs = this.o.clock.nowMs();
    const moves: StockMoveWrite[] = [];
    let userId: UuidV7 | null = null;
    const user = async () => {
      if (userId !== null) return userId;
      const actor = await this.actor(org, p.cloudUserId);
      const who = await this.attribution(org, actor, nowMs);
      if (who.commands.length > 0) await this.write(org, who.commands, nowMs);
      userId = who.userId;
      return userId;
    };
    for (const line of p.lines) {
      const product = await this.o.store.loadOrgRow(org, 'products', line.productId);
      if (product === null || product.unlimited === true || product.trackBatches === true) continue;
      const done = net.get(line.productId) ?? { q: 0n, c: 0n };
      if (p.taken && done.q === 0n) {
        const cur = await this.o.store.branchStockOf(org, p.storeId, line.productId, null);
        moves.push({
          productId: line.productId,
          variantId: null,
          qtyDelta: -line.qtyMilli,
          costDelta: -costShare(cur.qtyMilli, cur.costTiyin, line.qtyMilli),
          reason: 'sale',
          sourceType: 'sale',
          sourceId: p.orderId,
          userId: await user(),
          note: null,
        });
      } else if (!p.taken && done.q < 0n) {
        moves.push({
          productId: line.productId,
          variantId: null,
          qtyDelta: -done.q,
          costDelta: -done.c,
          reason: 'return',
          sourceType: 'return',
          sourceId: p.orderId,
          userId: await user(),
          note: null,
        });
      }
    }
    if (moves.length > 0) await this.writeStockMoves(org, p.storeId, moves, nowMs);
    return moves.length;
  }

  private async requireKassalessBranch(org: UuidV7, storeId: UuidV7): Promise<void> {
    if (!(await this.o.store.storeBelongs(org, storeId))) {
      throw new CabinetWriteError('NOT_FOUND', 'Branch not found');
    }
    if (await this.o.store.hasActiveKassa(org, storeId)) {
      throw new CabinetWriteError(
        'CONFLICT',
        'This branch has a kassa: receive and write off goods there',
      );
    }
  }

  private async requireStockProduct(org: UuidV7, line: StockMoveLineInput): Promise<void> {
    const product = await this.o.store.loadOrgRow(org, 'products', line.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    if (product.unlimited === true) {
      throw new CabinetWriteError('VALIDATION', 'This product keeps no stock');
    }
    if (product.trackBatches === true) {
      throw new CabinetWriteError('VALIDATION', 'Batch-tracked goods are received at the kassa');
    }
    const unit = String(product.unit);
    if ((unit === 'dona' || unit === 'qadoq') && line.qtyMilli % 1000n !== 0n) {
      throw new CabinetWriteError('VALIDATION', 'Whole units only for this product');
    }
    if (product.hasVariants === true) {
      if (line.variantId === null) throw new CabinetWriteError('VALIDATION', 'Choose a variant');
      const variants = await this.o.store.listVariantRows(org, line.productId);
      if (!variants.some((v) => v.id === line.variantId)) {
        throw new CabinetWriteError('NOT_FOUND', 'Variant not found');
      }
    } else if (line.variantId !== null) {
      throw new CabinetWriteError('VALIDATION', 'This product has no variants');
    }
  }

  private async writeStockMoves(
    org: UuidV7,
    storeId: UuidV7,
    moves: readonly StockMoveWrite[],
    nowMs: UnixMs,
  ): Promise<void> {
    const commands: CloudCommand[] = moves.map((m) => {
      const id = this.o.idGen.nextId();
      return {
        entity: 'stock_moves',
        entityId: id,
        type: 'stock_move.created',
        payload: {
          id,
          organizationId: org,
          storeId,
          deviceId: id, // replaced by the writer
          hlc: '', // replaced by the writer
          createdAtMs: String(nowMs),
          productId: m.productId,
          variantId: m.variantId,
          batchId: null,
          qtyDelta: m.qtyDelta.toString(),
          costValueDelta: m.costDelta.toString(),
          reason: m.reason,
          sourceType: m.sourceType,
          sourceId: m.sourceId,
          createdByUserId: m.userId,
          note: m.note,
        },
      };
    });
    const res = await this.o.writer.write({ organizationId: org, storeId, nowMs, commands });
    const bad = res.results.find((r) => r.status !== 'accepted' && r.status !== 'duplicate');
    if (bad) {
      throw new CabinetWriteError(
        'REJECTED',
        `Stock change was not accepted (${bad.status}${bad.reason ? `: ${bad.reason}` : ''}${
          bad.error ? ` ${bad.error}` : ''
        })`,
      );
    }
  }

  /** A product's sale rules (defaults when it has none). */
  async getSaleRules(p: {
    readonly organizationId: UuidV7;
    readonly productId: UuidV7;
  }): Promise<SaleRulesView> {
    const product = await this.o.store.loadOrgRow(p.organizationId, 'products', p.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    const row = await this.o.store.loadSaleRulesRow(p.organizationId, p.productId);
    return toSaleRulesView(p.productId, row);
  }

  /**
   * Sets a product's sale rules; "no restriction" values remove the row. Written as an ordinary
   * sync event, so every kassa of the organization receives it by the normal pull.
   */
  async setSaleRules(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly productId: UuidV7;
    readonly values: ProductSaleRuleValues;
  }): Promise<SaleRulesView> {
    const v = p.values;
    if (
      (v.minAge !== null && (v.minAge < 1 || v.minAge > 99)) ||
      (v.qtyStep !== null && (v.qtyStep <= 0n || v.qtyStep > 1_000_000_000n)) ||
      (v.minQty !== null && (v.minQty <= 0n || v.minQty > 1_000_000_000n))
    ) {
      throw new CabinetWriteError('VALIDATION', 'Sale rule is out of range');
    }
    const org = p.organizationId;
    await this.actor(org, p.cloudUserId);
    const product = await this.o.store.loadOrgRow(org, 'products', p.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    const live = await this.o.store.loadSaleRulesRow(org, p.productId);
    const nowMs = this.o.clock.nowMs();
    const now = String(nowMs);
    if (isUnrestricted(v)) {
      if (live !== null) {
        await this.write(
          org,
          [
            {
              entity: 'product_sale_rules',
              entityId: parseUuidV7(String(live.id)),
              type: 'product_sale_rules.deleted',
              payload: { ...live, updatedAtMs: now, deletedAtMs: now },
            },
          ],
          nowMs,
        );
      }
      return toSaleRulesView(p.productId, null);
    }
    const values: SyncRow = {
      minAge: v.minAge,
      prescriptionRequired: v.prescriptionRequired,
      onlineSaleAllowed: v.onlineSaleAllowed,
      deliveryAllowed: v.deliveryAllowed,
      qtyStep: v.qtyStep === null ? null : v.qtyStep.toString(),
      minQty: v.minQty === null ? null : v.minQty.toString(),
      approxWeight: v.approxWeight,
      markingRequired: v.markingRequired,
      licenceKind: v.licenceKind,
    };
    let payload: SyncRow;
    let type: string;
    if (live !== null) {
      const cur = toSaleRulesView(p.productId, live);
      const next = toSaleRulesView(p.productId, { ...live, ...values });
      if (JSON.stringify(cur) === JSON.stringify(next)) return cur;
      payload = { ...live, ...values, updatedAtMs: now };
      type = 'product_sale_rules.updated';
    } else {
      const id = this.o.idGen.nextId();
      payload = {
        id,
        organizationId: org,
        productId: p.productId,
        ...values,
        deviceId: id, // replaced by the writer
        hlc: '', // replaced by the writer
        createdAtMs: now,
        updatedAtMs: now,
        deletedAtMs: null,
      };
      type = 'product_sale_rules.created';
    }
    await this.write(
      org,
      [
        {
          entity: 'product_sale_rules',
          entityId: parseUuidV7(String(payload.id)),
          type,
          payload,
        },
      ],
      nowMs,
    );
    return toSaleRulesView(p.productId, payload);
  }

  /** Branch prices of a product: the product, its variants and every live branch override. */
  async listBranchPrices(p: {
    readonly organizationId: UuidV7;
    readonly productId: UuidV7;
  }): Promise<BranchPricesView> {
    const org = p.organizationId;
    const product = await this.o.store.loadOrgRow(org, 'products', p.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    const [variants, overrides] = await Promise.all([
      this.o.store.listVariantRows(org, p.productId),
      this.o.store.listStoreOverrideRows(org, p.productId),
    ]);
    return {
      productId: p.productId,
      salePrice: String(product.salePrice),
      variants: variants.map((v) => ({
        id: String(v.id),
        name: String(v.name),
        salePrice: v.salePrice === null ? null : String(v.salePrice),
      })),
      overrides: overrides.map(toBranchOverride),
    };
  }

  /**
   * Sets a branch's own price and/or availability for a product or one of its variants. A null
   * price with `isAvailable` true removes the override. Written as an ordinary sync event, so
   * the branch's kassa receives it by the normal pull.
   */
  async setBranchPrice(p: {
    readonly organizationId: UuidV7;
    readonly cloudUserId: UuidV7;
    readonly productId: UuidV7;
    readonly storeId: UuidV7;
    readonly variantId: UuidV7 | null;
    readonly salePriceTiyin: bigint | null;
    readonly isAvailable: boolean;
  }): Promise<BranchOverrideView | null> {
    if (
      p.salePriceTiyin !== null &&
      (p.salePriceTiyin < 0n || p.salePriceTiyin > MAX_PRICE_TIYIN)
    ) {
      throw new CabinetWriteError('VALIDATION', 'Price is out of range');
    }
    const org = p.organizationId;
    await this.actor(org, p.cloudUserId);
    const product = await this.o.store.loadOrgRow(org, 'products', p.productId);
    if (product === null) throw new CabinetWriteError('NOT_FOUND', 'Product not found');
    if (!(await this.o.store.storeBelongs(org, p.storeId))) {
      throw new CabinetWriteError('NOT_FOUND', 'Branch not found');
    }
    if (p.variantId !== null) {
      const variants = await this.o.store.listVariantRows(org, p.productId);
      if (!variants.some((v) => v.id === p.variantId)) {
        throw new CabinetWriteError('NOT_FOUND', 'Variant not found');
      }
    }
    const live = (await this.o.store.listStoreOverrideRows(org, p.productId)).find(
      (r) => r.targetStoreId === p.storeId && (r.variantId ?? null) === p.variantId,
    );
    const nowMs = this.o.clock.nowMs();
    const now = String(nowMs);
    const price = p.salePriceTiyin === null ? null : p.salePriceTiyin.toString();
    const clear = price === null && p.isAvailable;
    if (clear) {
      if (live === undefined) return null;
      await this.write(
        org,
        [
          {
            entity: 'store_product_overrides',
            entityId: parseUuidV7(String(live.id)),
            type: 'store_product_override.deleted',
            payload: { ...live, updatedAtMs: now, deletedAtMs: now },
          },
        ],
        nowMs,
      );
      return null;
    }
    let payload: SyncRow;
    let type: string;
    if (live !== undefined) {
      const same =
        (live.salePrice === null ? null : String(live.salePrice)) === price &&
        live.isAvailable === p.isAvailable;
      if (same) return toBranchOverride(live);
      payload = { ...live, salePrice: price, isAvailable: p.isAvailable, updatedAtMs: now };
      type = 'store_product_override.updated';
    } else {
      const id = this.o.idGen.nextId();
      payload = {
        id,
        organizationId: org,
        targetStoreId: p.storeId,
        productId: p.productId,
        variantId: p.variantId,
        salePrice: price,
        isAvailable: p.isAvailable,
        deviceId: id, // replaced by the writer
        hlc: '', // replaced by the writer
        createdAtMs: now,
        updatedAtMs: now,
        deletedAtMs: null,
      };
      type = 'store_product_override.created';
    }
    await this.write(
      org,
      [
        {
          entity: 'store_product_overrides',
          entityId: parseUuidV7(String(payload.id)),
          type,
          payload,
        },
      ],
      nowMs,
    );
    return toBranchOverride(payload);
  }
}
