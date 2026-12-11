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
  type UnixMs,
  type UuidV7,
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

export type CabinetWriteErrorCode = 'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION' | 'REJECTED';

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
