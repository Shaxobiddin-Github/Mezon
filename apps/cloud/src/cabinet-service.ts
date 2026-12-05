import {
  type CabinetActor,
  type CloudCabinetStore,
  type CloudCommand,
  type CloudEventWriter,
  cabinetAttributionUserCommand,
  priceChangeCommands,
} from '@mezon/db-cloud';
import {
  type ProductSaleRuleValues,
  type UnixMs,
  type UuidV7,
  isUnrestricted,
  parseUuidV7,
} from '@mezon/domain';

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
