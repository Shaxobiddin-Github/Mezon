import {
  type PlaceShopOrderResponseDto,
  type PublicShopProductDto,
  type PublicShopResponseDto,
  type ShopOrderDto,
} from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { formatSom } from '../utils/format.js';
import { LocaleSelect } from './LocaleSelect.js';
import { CartPanel, type CheckoutForm } from './shop/CartPanel.js';
import { OrderTracker } from './shop/OrderTracker.js';
import { ProductCard, ProductSkeleton } from './shop/ProductCard.js';
import { ProductSheet } from './shop/ProductSheet.js';
import { Sheet } from './shop/Sheet.js';
import {
  type Cart,
  SHOP_SORTS,
  type ShopSort,
  bumpQty,
  hasModifiers,
  cartLines,
  cartTotal,
  categoryCounts,
  filterProducts,
  formatPhoneInput,
  setQty,
  sortProducts,
} from './shop/shop-logic.js';
import { ShopIcon } from './shop/ShopIcon.js';

type OrderRef = { readonly id: string; readonly token: string } | null;
type Shopper = { readonly name: string; readonly phone: string; readonly address: string };

const EMPTY_CART: Cart = {};
const NO_ORDER: OrderRef = null;
const NO_FAVS: readonly string[] = [];
const NO_SHOPPER: Shopper = { name: '', phone: '', address: '' };
const PAGE = 30;
/** Stage 9: request header carrying a B2B buyer's personal link token. */
const B2B_HEADER = 'x-guzar-b2b';

/**
 * Stage 9: a B2B buyer opens the shop with `?b2b=<token>` once; the token is kept in this browser
 * (per shop) and taken out of the address bar, so it is not shared by copying the URL.
 */
function takeB2bToken(slug: string): string | null {
  const key = `guzar.b2b.${slug}`;
  try {
    const url = new URL(window.location.href);
    const fromUrl = url.searchParams.get('b2b');
    if (fromUrl !== null && /^[A-Za-z0-9_-]{16,128}$/.test(fromUrl)) {
      localStorage.setItem(key, fromUrl);
      url.searchParams.delete('b2b');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      return fromUrl;
    }
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function forgetB2bToken(slug: string) {
  try {
    localStorage.removeItem(`guzar.b2b.${slug}`);
  } catch {
    // Storage may be blocked; nothing to forget then.
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // private mode: the cart simply is not remembered
  }
}

const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/**
 * V2 / F5 public shop window at `/s/<slug>`, C33 marketplace layout: no login, phone first, the
 * cart, favourites and the shopper's contact details live in this browser. Prices shown are
 * informative; the server prices the order again when it is placed.
 */
export const PublicShopPage: React.FC<{ readonly slug: string }> = ({ slug }) => {
  const [data, setData] = useState<PublicShopResponseDto | null>(null);
  const [missing, setMissing] = useState(false);
  const [cart, setCart] = useState<Cart>(() => readJson(`guzar.cart.${slug}`, EMPTY_CART));
  const [favs, setFavs] = useState<readonly string[]>(() =>
    readJson(`guzar.favs.${slug}`, NO_FAVS),
  );
  const [category, setCategory] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<ShopSort>('default');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [favView, setFavView] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [opened, setOpened] = useState<PublicShopProductDto | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<OrderRef>(() => readJson(`guzar.order.${slug}`, NO_ORDER));
  const [order, setOrder] = useState<ShopOrderDto | null>(null);
  const [thanks, setThanks] = useState<number | null>(null);
  const [showTop, setShowTop] = useState(false);
  const [b2bToken, setB2bToken] = useState<string | null>(() => takeB2bToken(slug));
  const b2bHeaders = useMemo<Record<string, string>>(() => {
    const h: Record<string, string> = {};
    if (b2bToken) h[B2B_HEADER] = b2bToken;
    return h;
  }, [b2bToken]);

  useEffect(() => {
    void fetch(`/api/v1/public/shops/${encodeURIComponent(slug)}`, { headers: b2bHeaders })
      .then(async (r) => {
        if (!r.ok) {
          setMissing(true);
          return;
        }
        const body = (await r.json()) as PublicShopResponseDto;
        // A link the merchant renewed or switched off: back to the ordinary window.
        if (b2bToken !== null && body.shop.b2b === undefined) {
          forgetB2bToken(slug);
          setB2bToken(null);
        }
        setData(body);
        document.title = body.shop.title;
      })
      .catch(() => setMissing(true));
  }, [slug, b2bHeaders, b2bToken]);

  useEffect(() => writeJson(`guzar.cart.${slug}`, cart), [cart, slug]);
  useEffect(() => writeJson(`guzar.favs.${slug}`, favs), [favs, slug]);

  useEffect(() => {
    const onScroll = () => setShowTop(window.scrollY > 900);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const loadOrder = useCallback(async () => {
    if (!placed) return;
    const r = await fetch(
      `/api/v1/public/shops/${encodeURIComponent(slug)}/orders/${encodeURIComponent(placed.id)}?t=${encodeURIComponent(placed.token)}`,
    ).catch(() => null);
    if (r?.ok) setOrder(((await r.json()) as { order: ShopOrderDto }).order);
  }, [placed, slug]);

  useEffect(() => {
    void loadOrder();
    if (!placed) return undefined;
    const timer = setInterval(() => void loadOrder(), 20_000);
    return () => clearInterval(timer);
  }, [loadOrder, placed]);

  const products = useMemo(() => data?.products ?? [], [data]);
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const categories = useMemo(() => categoryCounts(products), [products]);
  const favSet = useMemo(() => new Set(favs), [favs]);
  const shown = useMemo(
    () =>
      sortProducts(
        filterProducts(products, {
          category,
          search,
          onlyAvailable,
          onlyIds: favView ? favSet : null,
        }),
        sort,
      ),
    [products, category, search, onlyAvailable, favView, favSet, sort],
  );
  const lines = useMemo(() => cartLines(cart, byId), [cart, byId]);
  const total = cartTotal(lines);
  const count = lines.length;
  const filtersOn = category !== null || search.trim() !== '' || onlyAvailable || favView;

  // A new filter starts from the first page of goods again.
  useEffect(() => setLimit(PAGE), [category, search, sort, onlyAvailable, favView]);

  const bump = (p: PublicShopProductDto, dir: 1 | -1, key?: string) => {
    // A dish with modifiers is chosen in its card first.
    if (key === undefined && dir === 1 && hasModifiers(p)) {
      setOpened(p);
      return;
    }
    setCart((c) => bumpQty(c, p, dir, key ?? p.id));
  };
  const toggleFav = (id: string) =>
    setFavs((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));
  const resetFilters = () => {
    setCategory(null);
    setSearch('');
    setOnlyAvailable(false);
    setFavView(false);
  };
  const closeProduct = useCallback(() => setOpened(null), []);
  const closeCart = useCallback(() => setCartOpen(false), []);
  const closeThanks = useCallback(() => setThanks(null), []);

  const shopper = readJson<Shopper>('guzar.shopper', NO_SHOPPER);
  const fulfilmentModes = data?.shop.fulfilmentModes ?? (['pickup', 'delivery'] as const);
  const minOrderTotal = BigInt(data?.shop.minOrderTotal ?? '0');
  const initialForm: CheckoutForm = {
    name: shopper.name,
    phone: formatPhoneInput(shopper.phone),
    fulfilment: fulfilmentModes[0] ?? 'pickup',
    address: shopper.address,
    note: '',
  };

  const place = async (form: CheckoutForm) => {
    setSending(true);
    setError(null);
    try {
      const r = await fetch(`/api/v1/public/shops/${encodeURIComponent(slug)}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...b2bHeaders },
        body: JSON.stringify({
          customerName: form.name.trim(),
          customerPhone: form.phone,
          fulfilment: form.fulfilment,
          ...(form.fulfilment === 'delivery' ? { address: form.address.trim() } : {}),
          ...(form.note.trim() ? { note: form.note.trim() } : {}),
          lines: lines.map((l) => ({
            productId: l.product.id,
            qty: String(l.qty),
            ...(l.options.length > 0 ? { options: l.options.map((o) => o.id) } : {}),
          })),
          ...(form.ageConfirmed ? { ageConfirmed: true } : {}),
          ...(form.fulfilment === 'delivery' && form.deliveryZone
            ? { deliveryZone: form.deliveryZone }
            : {}),
          ...(form.paymentMethod ? { paymentMethod: form.paymentMethod } : {}),
        }),
      });
      if (r.status === 409) {
        const err = (await r.json().catch(() => ({}))) as { code?: string };
        // Stage 9: the order is over the buyer's credit left.
        if (err.code === 'CREDIT_LIMIT_EXCEEDED') {
          setError(t('shop.public.b2b.overLimit'));
          return;
        }
        // OPTION_NOT_AVAILABLE or INSUFFICIENT_STOCK: something ran out meanwhile.
        setError(t('shop.public.unavailable'));
        return;
      }
      if (r.status === 400) {
        const err = (await r.json().catch(() => ({}))) as {
          code?: string;
          details?: { minTotal?: string };
        };
        if (err.code === 'ORDER_BELOW_MINIMUM') {
          const amount = err.details?.minTotal ?? minOrderTotal.toString();
          setError(t('shop.public.belowMinimum', { amount: formatSom(amount) }));
          return;
        }
        const ruleMessage: Record<string, string> = {
          AGE_CONFIRMATION_REQUIRED: t('shop.public.ageRequired'),
          DELIVERY_NOT_ALLOWED: t('shop.public.pickupOnly'),
          QTY_RULE_VIOLATION: t('shop.public.qtyRule'),
          DELIVERY_ZONE_REQUIRED: t('shop.public.zoneRequired'),
          PAYMENT_METHOD_NOT_OFFERED: t('shop.public.checkForm'),
          NOT_SERVED_NOW: t('shop.public.notServedNow'),
          OPTIONS_INVALID: t('shop.public.optionsInvalid'),
          SHOP_CLOSED: t('shop.public.closedNow'),
        };
        if (err.code !== undefined && ruleMessage[err.code] !== undefined) {
          setError(ruleMessage[err.code]);
          return;
        }
      }
      if (!r.ok) {
        setError(r.status === 429 ? t('shop.public.tooMany') : t('shop.public.checkForm'));
        return;
      }
      const body = (await r.json()) as PlaceShopOrderResponseDto;
      const ref = { id: body.order.id, token: body.accessToken };
      writeJson(`guzar.order.${slug}`, ref);
      writeJson('guzar.shopper', {
        name: form.name.trim(),
        phone: form.phone,
        address: form.fulfilment === 'delivery' ? form.address.trim() : shopper.address,
      });
      setPlaced(ref);
      setOrder(body.order);
      setCart({});
      setCartOpen(false);
      setThanks(body.order.orderNo);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      setError(t('shop.public.network'));
    } finally {
      setSending(false);
    }
  };

  if (missing) {
    return (
      <div className="grid min-h-screen place-items-center bg-slate-50 p-6 text-center">
        <div className="space-y-3">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-slate-100 text-slate-400">
            <ShopIcon name="store" className="h-8 w-8" />
          </span>
          <p className="text-lg font-semibold text-slate-700">{t('shop.public.notFound')}</p>
        </div>
      </div>
    );
  }

  const shop = data?.shop;
  const similar =
    opened === null
      ? []
      : products
          .filter((p) => p.id !== opened.id && p.category === opened.category && p.available)
          .slice(0, 10);

  const searchBox = (extra: string) => (
    <label
      className={`flex items-center gap-2 rounded-2xl bg-slate-100 px-3.5 py-2.5 ring-indigo-200 transition focus-within:bg-white focus-within:ring-2 ${extra}`}
    >
      <ShopIcon name="search" className="h-5 w-5 shrink-0 text-slate-400" />
      <input
        className="w-full min-w-0 bg-transparent text-[15px] outline-none placeholder:text-slate-400 md:text-sm"
        placeholder={t('shop.public.search')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        data-testid="shop-search"
      />
      {search && (
        <button type="button" aria-label={t('admin.menu.close')} onClick={() => setSearch('')}>
          <ShopIcon name="close" className="h-4 w-4 text-slate-400" />
        </button>
      )}
    </label>
  );

  return (
    <div className="min-h-screen bg-[#f4f5f9] pb-24 lg:pb-10">
      {/* Header: shop, search, favourites and cart; categories under it, all stay on top. */}
      <header className="sticky top-0 z-30 bg-white/95 shadow-[0_1px_0_rgba(15,23,42,0.06)] backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            className="flex min-w-0 items-center gap-2.5 text-left"
            onClick={() => {
              resetFilters();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-lg font-extrabold text-white shadow-sm">
              {(shop?.title ?? '·').trim().charAt(0).toUpperCase()}
            </span>
            <span className="min-w-0 truncate text-base font-extrabold tracking-tight text-slate-900 sm:text-lg">
              {shop?.title ?? ''}
            </span>
          </button>

          {searchBox('mx-2 hidden flex-1 md:flex')}

          <div className="ml-auto flex shrink-0 items-center gap-1 md:ml-0">
            <button
              type="button"
              className={`relative flex flex-col items-center rounded-xl px-2.5 py-1 text-[11px] font-medium transition ${favView ? 'text-rose-600' : 'text-slate-600 hover:text-slate-900'}`}
              aria-pressed={favView}
              aria-label={t('shop.public.favorites')}
              data-testid="shop-fav-view"
              onClick={() => setFavView((v) => !v)}
            >
              <ShopIcon name="heart" filled={favView} className="h-6 w-6" />
              <span className="hidden sm:block">{t('shop.public.favorites')}</span>
              {favs.length > 0 && (
                <span className="absolute right-1 top-0 grid h-4 min-w-4 place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                  {favs.length}
                </span>
              )}
            </button>
            <button
              type="button"
              className="relative flex flex-col items-center rounded-xl px-2.5 py-1 text-[11px] font-medium text-slate-600 transition hover:text-slate-900"
              aria-label={t('shop.public.cartTitle')}
              data-testid="shop-cart-open"
              onClick={() => setCartOpen(true)}
            >
              <ShopIcon name="bag" className="h-6 w-6" />
              <span className="hidden sm:block">{t('shop.public.cartTitle')}</span>
              {count > 0 && (
                <span className="absolute right-1 top-0 grid h-4 min-w-4 place-items-center rounded-full bg-indigo-600 px-1 text-[10px] font-bold text-white">
                  {count}
                </span>
              )}
            </button>
            <div className="hidden w-28 sm:block">
              <LocaleSelect />
            </div>
          </div>
        </div>

        <div className="mx-auto max-w-6xl px-4 pb-2.5 md:hidden">{searchBox('')}</div>

        {categories.length > 0 && (
          <nav className="border-t border-slate-100">
            <div className="mx-auto flex max-w-6xl gap-2 overflow-x-auto px-4 py-2.5 [scrollbar-width:none]">
              {[{ name: null, count: products.length }, ...categories].map((c) => {
                const on = category === c.name && !favView;
                return (
                  <button
                    key={c.name ?? 'all'}
                    type="button"
                    onClick={() => {
                      setCategory(c.name);
                      setFavView(false);
                    }}
                    data-testid="shop-category"
                    className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-semibold transition ${
                      on
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {c.name ?? t('shop.public.all')}
                    <span className={`text-xs ${on ? 'text-slate-300' : 'text-slate-400'}`}>
                      {c.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </header>

      <main className="mx-auto max-w-6xl space-y-4 px-4 py-4 sm:space-y-5 sm:py-5">
        {shop?.b2b && (
          <section
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-indigo-50 px-4 py-3 text-sm text-indigo-950 ring-1 ring-indigo-200"
            data-testid="shop-b2b"
          >
            <div>
              <div className="font-bold">
                {t('shop.public.b2b.title', { company: shop.b2b.companyName })}
              </div>
              <div className="text-indigo-800">
                {shop.b2b.discountBp > 0 &&
                  `${t('shop.public.b2b.discount', { percent: String(shop.b2b.discountBp / 100) })} · `}
                {shop.b2b.creditAllowed
                  ? shop.b2b.overdue
                    ? t('shop.public.b2b.overdue')
                    : t('shop.public.b2b.creditLeft', { amount: formatSom(shop.b2b.creditLeft) })
                  : t('shop.public.b2b.noCredit')}
              </div>
            </div>
            <button
              type="button"
              className="rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200"
              onClick={() => {
                forgetB2bToken(slug);
                setB2bToken(null);
              }}
            >
              {t('shop.public.b2b.leave')}
            </button>
          </section>
        )}
        {order && (
          <OrderTracker
            order={order}
            shopPhone={shop?.phone ?? null}
            onHide={() => {
              writeJson(`guzar.order.${slug}`, null);
              setPlaced(null);
              setOrder(null);
            }}
          />
        )}

        {shop && !filtersOn && (
          <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-600 via-indigo-600 to-violet-600 p-5 text-white shadow-sm sm:p-7">
            <div className="pointer-events-none absolute -right-10 -top-16 h-56 w-56 rounded-full bg-white/10" />
            <div className="pointer-events-none absolute -bottom-20 right-24 h-40 w-40 rounded-full bg-white/5" />
            <div className="relative flex items-start gap-4">
              <span className="hidden h-16 w-16 shrink-0 place-items-center rounded-2xl bg-white/15 text-3xl font-extrabold ring-1 ring-white/25 sm:grid">
                {shop.title.trim().charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 space-y-2">
                <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">{shop.title}</h1>
                {shop.about && (
                  <div>
                    <p
                      className={`whitespace-pre-line text-sm text-indigo-50/90 ${aboutOpen ? '' : 'line-clamp-2'}`}
                    >
                      {shop.about.replace(/\n\s*\n+/g, '\n')}
                    </p>
                    {shop.about.length > 90 && (
                      <button
                        type="button"
                        className="mt-1 text-xs font-semibold text-white underline-offset-2 hover:underline"
                        onClick={() => setAboutOpen((v) => !v)}
                      >
                        {aboutOpen ? t('shop.public.less') : t('shop.public.more')}
                      </button>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 pt-1 text-xs font-semibold">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5">
                    <ShopIcon name="box" className="h-3.5 w-3.5" />
                    {t('shop.public.productsCount', { count: String(products.length) })}
                  </span>
                  {shop.address && (
                    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5">
                      <ShopIcon name="pin" className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{shop.address}</span>
                    </span>
                  )}
                  {shop.bookingEnabled && (
                    <a
                      href={`/bron/${slug}`}
                      className="inline-flex items-center gap-1.5 rounded-full bg-amber-300 px-3 py-1.5 font-semibold text-slate-900 hover:bg-amber-200"
                      data-testid="shop-book"
                    >
                      <ShopIcon name="clock" className="h-3.5 w-3.5" />
                      {t('shop.public.book')}
                    </a>
                  )}
                  {shop.phone && (
                    <a
                      href={telHref(shop.phone)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-indigo-700 hover:bg-indigo-50"
                    >
                      <ShopIcon name="phone" className="h-3.5 w-3.5" />
                      {shop.phone}
                    </a>
                  )}
                </div>
              </div>
            </div>
            <div className="relative mt-4 grid grid-cols-2 gap-2 text-xs sm:max-w-md">
              <div className="flex items-center gap-2 rounded-2xl bg-white/10 px-3 py-2.5">
                <ShopIcon name="store" className="h-5 w-5 shrink-0" />
                <span className="font-semibold">{t('shop.public.pickup')}</span>
              </div>
              <div className="flex items-center gap-2 rounded-2xl bg-white/10 px-3 py-2.5">
                <ShopIcon name="truck" className="h-5 w-5 shrink-0" />
                <span className="font-semibold">{t('shop.public.delivery')}</span>
              </div>
            </div>
          </section>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-extrabold tracking-tight text-slate-900 sm:text-xl">
            {favView
              ? t('shop.public.favorites')
              : (category ??
                (search.trim() ? t('shop.public.results') : t('shop.public.allGoods')))}
            <span className="ml-2 text-sm font-medium text-slate-400">
              {t('shop.public.productsCount', { count: String(shown.length) })}
            </span>
          </h2>
          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer select-none items-center gap-2 rounded-xl bg-white px-3 py-2 text-sm font-medium text-slate-700 ring-1 ring-slate-200">
              <input
                type="checkbox"
                className="peer sr-only"
                checked={onlyAvailable}
                data-testid="shop-only-available"
                onChange={(e) => setOnlyAvailable(e.target.checked)}
              />
              <span className="relative h-5 w-9 rounded-full bg-slate-300 transition after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition peer-checked:bg-indigo-600 peer-checked:after:translate-x-4" />
              <span className="hidden sm:inline">{t('shop.public.onlyAvailable')}</span>
              <span className="sm:hidden">{t('shop.public.inStock')}</span>
            </label>
            <label className="flex items-center gap-1.5 rounded-xl bg-white py-2 pl-3 pr-1 text-sm ring-1 ring-slate-200">
              <ShopIcon name="sliders" className="h-4 w-4 text-slate-500" />
              <select
                className="bg-transparent pr-1 text-sm font-medium text-slate-700 outline-none"
                value={sort}
                aria-label={t('shop.public.sort.label')}
                data-testid="shop-sort"
                onChange={(e) => setSort(e.target.value as ShopSort)}
              >
                {SHOP_SORTS.map((s) => (
                  <option key={s} value={s}>
                    {t(`shop.public.sort.${s}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {!data ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
            {Array.from({ length: 10 }, (_, i) => (
              <ProductSkeleton key={i} />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-3xl bg-white px-6 py-16 text-center ring-1 ring-slate-200/70">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-slate-100 text-slate-400">
              <ShopIcon name={favView ? 'heart' : 'search'} className="h-8 w-8" />
            </span>
            <p className="max-w-xs text-sm text-slate-600">
              {favView ? t('shop.public.favEmpty') : t('shop.public.empty')}
            </p>
            {filtersOn && (
              <button
                type="button"
                className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
                onClick={resetFilters}
              >
                {t('shop.public.resetFilters')}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
              {shown.slice(0, limit).map((p) => (
                <ProductCard
                  key={p.id}
                  product={p}
                  qty={hasModifiers(p) ? 0 : (cart[p.id] ?? 0)}
                  favourite={favSet.has(p.id)}
                  onOpen={() => setOpened(p)}
                  onBump={(dir) => bump(p, dir)}
                  onToggleFavourite={() => toggleFav(p.id)}
                />
              ))}
            </div>
            {shown.length > limit && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  className="rounded-2xl bg-white px-6 py-3 text-sm font-semibold text-slate-800 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50"
                  data-testid="shop-more"
                  onClick={() => setLimit((l) => l + PAGE)}
                >
                  {t('shop.public.showMore', { count: String(shown.length - limit) })}
                </button>
              </div>
            )}
          </>
        )}

        {shop && (
          <footer className="mt-6 grid gap-4 rounded-3xl bg-white p-5 text-sm ring-1 ring-slate-200/70 sm:grid-cols-3">
            <div>
              <p className="font-bold text-slate-900">{shop.title}</p>
              <p className="mt-1 text-xs text-slate-500">{t('shop.public.payHint')}</p>
            </div>
            {shop.address && (
              <p className="flex items-start gap-2 text-slate-600">
                <ShopIcon name="pin" className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                {shop.address}
              </p>
            )}
            {shop.phone && (
              <a
                href={telHref(shop.phone)}
                className="flex items-center gap-2 font-semibold text-indigo-700"
              >
                <ShopIcon name="phone" className="h-4 w-4" />
                {shop.phone}
              </a>
            )}
            <div className="sm:hidden">
              <LocaleSelect />
            </div>
          </footer>
        )}
      </main>

      {count > 0 && !cartOpen && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 p-3 backdrop-blur lg:hidden">
          <button
            type="button"
            className="mx-auto flex h-12 w-full max-w-xl items-center justify-between rounded-2xl bg-indigo-600 px-4 text-white shadow-lg"
            data-testid="shop-cart-btn"
            onClick={() => setCartOpen(true)}
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              <ShopIcon name="bag" className="h-5 w-5" />
              {t('shop.public.cart', { count: String(count) })}
            </span>
            <span className="text-base font-extrabold tabular-nums">
              {formatSom(total.toString())}
            </span>
          </button>
        </div>
      )}

      {showTop && (
        <button
          type="button"
          className={`fixed right-4 z-30 grid h-11 w-11 place-items-center rounded-full bg-white text-slate-700 shadow-lg ring-1 ring-slate-200 hover:text-indigo-700 ${count > 0 ? 'bottom-24 lg:bottom-6' : 'bottom-6'}`}
          aria-label={t('shop.public.toTop')}
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <ShopIcon name="arrowUp" />
        </button>
      )}

      {opened && (
        <ProductSheet
          product={opened}
          cart={cart}
          favourite={favSet.has(opened.id)}
          similar={similar}
          onClose={closeProduct}
          onBump={(dir, key) => bump(opened, dir, key)}
          onToggleFavourite={() => toggleFav(opened.id)}
          onOpenCart={() => {
            setOpened(null);
            setCartOpen(true);
          }}
          onOpenProduct={setOpened}
        />
      )}

      {cartOpen && (
        <CartPanel
          lines={lines}
          total={total}
          initialForm={initialForm}
          fulfilmentModes={fulfilmentModes}
          minOrderTotal={minOrderTotal}
          ageConfirmationRequired={data?.shop.ageConfirmationRequired ?? true}
          delivery={{
            fee: BigInt(data?.shop.deliveryFee ?? '0'),
            freeFrom: BigInt(data?.shop.deliveryFreeFrom ?? '0'),
            zones: data?.shop.deliveryZones ?? [],
          }}
          paymentMethods={data?.shop.paymentMethods ?? ['cash']}
          sending={sending}
          error={error}
          onClose={closeCart}
          onBump={bump}
          onRemove={(id) => setCart((c) => setQty(c, id, 0))}
          onClear={() => setCart({})}
          onOpenProduct={(p) => {
            setCartOpen(false);
            setOpened(p);
          }}
          onPlace={(form) => void place(form)}
        />
      )}

      {thanks !== null && (
        <Sheet onClose={closeThanks} label={t('shop.public.thanks')} testId="shop-thanks">
          <div className="mx-auto flex w-full max-w-md flex-col items-center gap-3 px-6 pb-8 pt-6 text-center">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-emerald-100 text-emerald-600">
              <ShopIcon name="check" className="h-8 w-8" />
            </span>
            <p className="text-xl font-extrabold text-slate-900">{t('shop.public.thanks')}</p>
            <p className="text-sm font-semibold text-slate-700">
              {t('shop.public.yourOrder', { no: String(thanks) })}
            </p>
            <p className="text-sm text-slate-500">{t('shop.public.thanksHint')}</p>
            <button
              type="button"
              className="mt-2 h-11 w-full rounded-2xl bg-indigo-600 text-sm font-semibold text-white"
              onClick={closeThanks}
            >
              {t('shop.public.ok')}
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
};
