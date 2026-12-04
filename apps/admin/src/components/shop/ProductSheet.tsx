import type { PublicShopProductDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useState } from 'react';
import { formatQty, formatSom, unitLabel } from '../../utils/format.js';
import {
  type Cart,
  cartKey,
  choiceValid,
  orderableNow,
  priceWith,
  toggleOption,
} from './shop-logic.js';
import { ProductPhoto, QtyStepper } from './ProductCard.js';
import { Sheet } from './Sheet.js';
import { ShopIcon } from './ShopIcon.js';

/** Minutes after midnight as HH:MM. */
function hhmm(min: number): string {
  const m = min % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** C33: one product up close: big photo, price, quantity and goods from the same section. */
export const ProductSheet: React.FC<{
  readonly product: PublicShopProductDto;
  readonly cart: Cart;
  readonly favourite: boolean;
  readonly similar: readonly PublicShopProductDto[];
  readonly onClose: () => void;
  /** `key` is the cart line of the chosen modifiers. */
  readonly onBump: (dir: 1 | -1, key: string) => void;
  readonly onToggleFavourite: () => void;
  readonly onOpenCart: () => void;
  readonly onOpenProduct: (p: PublicShopProductDto) => void;
}> = ({
  product,
  cart,
  favourite,
  similar,
  onClose,
  onBump,
  onToggleFavourite,
  onOpenCart,
  onOpenProduct,
}) => {
  const [chosen, setChosen] = useState<string[]>([]);
  const key = cartKey(product.id, chosen);
  const qty = cart[key] ?? 0;
  const valid = choiceValid(product, chosen);
  const canOrder = orderableNow(product);
  const price = priceWith(product, chosen);
  return (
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
                {formatSom(price)}
              </div>
              <div className="text-sm text-slate-500">
                {t('shop.public.per', { unit: unitLabel(product.unit) })}
              </div>
              {(product.wholesaleTiers ?? []).length > 0 && (
                <ul className="mt-2 flex flex-wrap gap-1.5" data-testid="shop-tiers">
                  {(product.wholesaleTiers ?? []).map((tier) => (
                    <li
                      key={tier.minQty}
                      className="rounded-lg bg-indigo-50 px-2 py-1 text-xs font-semibold text-indigo-800"
                    >
                      {t('shop.public.tierFrom', {
                        qty: formatQty(tier.minQty),
                        unit: unitLabel(product.unit),
                        price: formatSom(tier.price),
                      })}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div
              className={`flex items-center gap-2 text-sm font-semibold ${product.available ? 'text-emerald-600' : 'text-slate-500'}`}
            >
              <span
                className={`h-2 w-2 rounded-full ${product.available ? 'bg-emerald-500' : 'bg-slate-400'}`}
              />
              {product.available ? t('shop.public.inStock') : t('shop.public.soldOut')}
            </div>
            {product.available && product.availableNow === false && (
              <p
                className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800"
                data-testid="shop-not-now"
              >
                {t('shop.public.servedFrom', {
                  from: hhmm(product.availableFromMin ?? 0),
                  to: hhmm(product.availableToMin ?? 1440),
                })}
              </p>
            )}
            {(product.modifierGroups ?? []).map((g) => (
              <fieldset
                key={g.id}
                className="flex flex-col gap-1.5"
                data-testid={`shop-group-${g.id}`}
              >
                <legend className="mb-1 text-sm font-bold text-slate-900">
                  {g.name}
                  <span className="ml-2 text-xs font-normal text-slate-500">
                    {g.min > 0
                      ? t('shop.public.pickRequired', { count: String(g.max) })
                      : t('shop.public.pickOptional', { count: String(g.max) })}
                  </span>
                </legend>
                {g.options.map((opt) => {
                  const on = chosen.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={!opt.available}
                      aria-pressed={on}
                      data-testid={`shop-option-${opt.id}`}
                      className={`flex items-center justify-between rounded-xl px-3 py-2 text-left text-sm ring-1 transition ${on ? 'bg-indigo-50 text-indigo-800 ring-indigo-300' : 'text-slate-700 ring-slate-200 hover:bg-slate-50'} disabled:opacity-50`}
                      onClick={() => setChosen((c) => toggleOption(product, c, g.id, opt.id))}
                    >
                      <span>
                        {opt.available ? opt.name : `${opt.name} · ${t('shop.public.soldOut')}`}
                      </span>
                      {opt.price !== '0' && (
                        <span className="tabular-nums">+{formatSom(opt.price)}</span>
                      )}
                    </button>
                  );
                })}
              </fieldset>
            ))}

            <div className="mt-auto flex flex-col gap-2 pt-2">
              {canOrder &&
                (qty === 0 ? (
                  <button
                    type="button"
                    className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-indigo-600 text-base font-semibold text-white shadow-sm transition hover:bg-indigo-700 active:scale-[0.99] disabled:opacity-50"
                    data-testid="shop-sheet-add"
                    disabled={!valid}
                    onClick={() => onBump(1, key)}
                  >
                    <ShopIcon name="bag" />
                    {t('shop.public.addToCart')}
                  </button>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <QtyStepper
                      product={product}
                      qty={qty}
                      onBump={(dir) => onBump(dir, key)}
                      size="md"
                    />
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
};
