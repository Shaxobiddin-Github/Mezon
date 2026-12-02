import type { PublicShopProductDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React from 'react';
import { formatSom, unitLabel } from '../../utils/format.js';
import { ProductPhoto, QtyStepper } from './ProductCard.js';
import { Sheet } from './Sheet.js';
import { ShopIcon } from './ShopIcon.js';

/** C33: one product up close: big photo, price, quantity and goods from the same section. */
export const ProductSheet: React.FC<{
  readonly product: PublicShopProductDto;
  readonly qty: number;
  readonly favourite: boolean;
  readonly similar: readonly PublicShopProductDto[];
  readonly onClose: () => void;
  readonly onBump: (dir: 1 | -1) => void;
  readonly onToggleFavourite: () => void;
  readonly onOpenCart: () => void;
  readonly onOpenProduct: (p: PublicShopProductDto) => void;
}> = ({
  product,
  qty,
  favourite,
  similar,
  onClose,
  onBump,
  onToggleFavourite,
  onOpenCart,
  onOpenProduct,
}) => (
  <Sheet onClose={onClose} label={product.name} testId="shop-product-sheet">
    <button
      type="button"
      className="absolute right-3 top-3 z-10 grid h-10 w-10 place-items-center rounded-full bg-white/90 text-slate-600 shadow-md backdrop-blur hover:text-slate-900"
      aria-label={t('admin.menu.close')}
      onClick={onClose}
    >
      <ShopIcon name="close" />
    </button>
    <div className="overflow-y-auto">
      <div className="grid gap-0 sm:grid-cols-2">
        <div className="bg-slate-50 p-4 sm:p-6">
          <ProductPhoto
            product={product}
            className="aspect-[4/3] w-full rounded-2xl sm:aspect-square"
            letterClass="text-7xl"
          />
        </div>
        <div className="flex flex-col gap-4 p-5 sm:p-6">
          {product.category && (
            <span className="w-fit rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
              {product.category}
            </span>
          )}
          <h2 className="text-xl font-bold leading-snug text-slate-900">{product.name}</h2>
          <div>
            <div className="text-3xl font-extrabold tracking-tight text-slate-900 tabular-nums">
              {formatSom(product.price)}
            </div>
            <div className="text-sm text-slate-500">
              {t('shop.public.per', { unit: unitLabel(product.unit) })}
            </div>
          </div>
          <div
            className={`flex items-center gap-2 text-sm font-semibold ${product.available ? 'text-emerald-600' : 'text-slate-500'}`}
          >
            <span
              className={`h-2 w-2 rounded-full ${product.available ? 'bg-emerald-500' : 'bg-slate-400'}`}
            />
            {product.available ? t('shop.public.inStock') : t('shop.public.soldOut')}
          </div>

          <div className="mt-auto flex flex-col gap-2 pt-2">
            {product.available &&
              (qty === 0 ? (
                <button
                  type="button"
                  className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-indigo-600 text-base font-semibold text-white shadow-sm transition hover:bg-indigo-700 active:scale-[0.99]"
                  data-testid="shop-sheet-add"
                  onClick={() => onBump(1)}
                >
                  <ShopIcon name="bag" />
                  {t('shop.public.addToCart')}
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <QtyStepper product={product} qty={qty} onBump={onBump} size="md" />
                  <button
                    type="button"
                    className="h-11 rounded-xl bg-indigo-600 px-3 text-sm font-semibold text-white transition hover:bg-indigo-700"
                    onClick={onOpenCart}
                  >
                    {t('shop.public.goToCart')}
                  </button>
                </div>
              ))}
            <button
              type="button"
              className={`flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-semibold ring-1 transition ${favourite ? 'bg-rose-50 text-rose-600 ring-rose-200' : 'text-slate-600 ring-slate-200 hover:bg-slate-50'}`}
              aria-pressed={favourite}
              onClick={onToggleFavourite}
            >
              <ShopIcon name="heart" filled={favourite} className="h-4 w-4" />
              {favourite ? t('shop.public.favRemove') : t('shop.public.favAdd')}
            </button>
          </div>
        </div>
      </div>

      {similar.length > 0 && (
        <section className="border-t border-slate-100 p-5 sm:p-6">
          <h3 className="mb-3 text-sm font-bold text-slate-900">{t('shop.public.similar')}</h3>
          <div className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-1">
            {similar.map((p) => (
              <button
                key={p.id}
                type="button"
                className="w-32 shrink-0 text-left"
                onClick={() => onOpenProduct(p)}
              >
                <ProductPhoto
                  product={p}
                  className="aspect-square w-full rounded-xl"
                  letterClass="text-2xl"
                />
                <div className="mt-1.5 text-sm font-bold text-slate-900 tabular-nums">
                  {formatSom(p.price)}
                </div>
                <div className="line-clamp-2 text-xs text-slate-600">{p.name}</div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  </Sheet>
);
