import type { PublicShopProductDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React from 'react';
import { formatQty, formatSom, unitLabel } from '../../utils/format.js';
import { stepOf, toneIndex } from './shop-logic.js';
import { ShopIcon } from './ShopIcon.js';

const TONES = [
  'from-indigo-100 to-indigo-200 text-indigo-700',
  'from-emerald-100 to-emerald-200 text-emerald-700',
  'from-amber-100 to-amber-200 text-amber-700',
  'from-rose-100 to-rose-200 text-rose-700',
  'from-sky-100 to-sky-200 text-sky-700',
  'from-violet-100 to-violet-200 text-violet-700',
] as const;

/** The product photo, or a soft coloured tile with the first letter when there is none. */
export const ProductPhoto: React.FC<{
  readonly product: PublicShopProductDto;
  readonly className?: string;
  readonly letterClass?: string;
}> = ({ product, className = '', letterClass = 'text-4xl' }) =>
  product.image ? (
    <img
      src={product.image}
      alt={product.name}
      loading="lazy"
      decoding="async"
      className={`bg-slate-100 object-cover ${className}`}
      data-testid="shop-product-image"
    />
  ) : (
    <div
      className={`grid place-items-center bg-gradient-to-br font-extrabold ${TONES[toneIndex(product.name, TONES.length)]} ${className}`}
      aria-hidden="true"
    >
      <span className={letterClass}>{product.name.trim().charAt(0).toUpperCase()}</span>
    </div>
  );

/** "−  1.5 kg  +" control used on cards, in the product window and in the cart. */
export const QtyStepper: React.FC<{
  readonly product: PublicShopProductDto;
  readonly qty: number;
  readonly onBump: (dir: 1 | -1) => void;
  readonly size?: 'sm' | 'md';
}> = ({ product, qty, onBump, size = 'sm' }) => {
  const pad = size === 'md' ? 'h-11 w-11' : 'h-9 w-9';
  return (
    <div
      className="flex items-center justify-between rounded-xl bg-indigo-50 text-indigo-700"
      data-testid="shop-qty"
    >
      <button
        type="button"
        className={`grid ${pad} place-items-center rounded-xl transition hover:bg-indigo-100 active:scale-95`}
        aria-label={t('shop.public.remove')}
        onClick={(e) => {
          e.stopPropagation();
          onBump(-1);
        }}
      >
        <ShopIcon name={qty <= stepOf(product.unit) ? 'trash' : 'minus'} className="h-4 w-4" />
      </button>
      <span className="min-w-0 truncate px-1 text-sm font-bold tabular-nums text-indigo-800">
        {formatQty(String(qty))} {unitLabel(product.unit)}
      </span>
      <button
        type="button"
        className={`grid ${pad} place-items-center rounded-xl transition hover:bg-indigo-100 active:scale-95`}
        aria-label={t('shop.public.add')}
        onClick={(e) => {
          e.stopPropagation();
          onBump(1);
        }}
      >
        <ShopIcon name="plus" />
      </button>
    </div>
  );
};

export const ProductCard: React.FC<{
  readonly product: PublicShopProductDto;
  readonly qty: number;
  readonly favourite: boolean;
  readonly onOpen: () => void;
  readonly onBump: (dir: 1 | -1) => void;
  readonly onToggleFavourite: () => void;
}> = ({ product, qty, favourite, onOpen, onBump, onToggleFavourite }) => (
  <article
    className="group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/70 transition hover:-translate-y-0.5 hover:shadow-lg"
    data-testid="shop-product"
    onClick={onOpen}
  >
    <div className="relative">
      <ProductPhoto
        product={product}
        className={`aspect-square w-full transition duration-300 group-hover:scale-[1.03] ${product.available ? '' : 'opacity-50 grayscale'}`}
      />
      <button
        type="button"
        className={`absolute right-2 top-2 grid h-9 w-9 place-items-center rounded-full bg-white/90 shadow-sm backdrop-blur transition hover:scale-110 ${favourite ? 'text-rose-500' : 'text-slate-400 hover:text-rose-500'}`}
        aria-label={favourite ? t('shop.public.favRemove') : t('shop.public.favAdd')}
        aria-pressed={favourite}
        data-testid="shop-fav"
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavourite();
        }}
      >
        <ShopIcon name="heart" filled={favourite} className="h-5 w-5" />
      </button>
      {!product.available && (
        <span className="absolute left-2 top-2 rounded-full bg-slate-900/75 px-2.5 py-1 text-[11px] font-semibold text-white">
          {t('shop.public.soldOut')}
        </span>
      )}
    </div>
    <div className="flex flex-1 flex-col gap-1 p-3">
      <div className="text-[17px] font-extrabold leading-tight tracking-tight text-slate-900 tabular-nums">
        {formatSom(product.price)}
      </div>
      <div className="text-[11px] font-medium text-slate-400">
        {t('shop.public.per', { unit: unitLabel(product.unit) })}
      </div>
      <h3 className="line-clamp-2 min-h-[2.5rem] text-[13px] leading-snug text-slate-700">
        {product.minAge ? (
          <span className="mr-1 rounded bg-red-50 px-1 text-[11px] font-bold text-red-700">
            {product.minAge}+
          </span>
        ) : null}
        {product.name}
      </h3>
      <div className="mt-auto pt-2">
        {!product.available ? (
          <span className="block rounded-xl bg-slate-100 py-2 text-center text-xs font-semibold text-slate-500">
            {t('shop.public.soldOut')}
          </span>
        ) : qty === 0 ? (
          <button
            type="button"
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 active:scale-[0.98]"
            data-testid="shop-add"
            onClick={(e) => {
              e.stopPropagation();
              onBump(1);
            }}
          >
            <ShopIcon name="bag" className="h-4 w-4" />
            {t('shop.public.add')}
          </button>
        ) : (
          <QtyStepper product={product} qty={qty} onBump={onBump} />
        )}
      </div>
    </div>
  </article>
);

/** Grey placeholder card shown while the shop loads. */
export const ProductSkeleton: React.FC = () => (
  <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200/70">
    <div className="aspect-square w-full animate-pulse bg-slate-200/70" />
    <div className="space-y-2 p-3">
      <div className="h-5 w-2/3 animate-pulse rounded bg-slate-200/70" />
      <div className="h-3 w-full animate-pulse rounded bg-slate-100" />
      <div className="h-3 w-4/5 animate-pulse rounded bg-slate-100" />
      <div className="h-9 w-full animate-pulse rounded-xl bg-slate-100" />
    </div>
  </div>
);
