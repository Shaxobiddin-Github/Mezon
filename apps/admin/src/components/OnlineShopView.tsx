import type {
  ShopProductMenuDto,
  AdminShopProductDto,
  AdminShopSettingsDto,
  ShopOrderDto,
  ShopOrderStatusDto,
} from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AdminApiError, adminApi } from '../api-client.js';
import { textToMilli } from './SaleRulesEditor.js';
import {
  describeApiError,
  formatDateTime,
  formatQty,
  formatSom,
  unitLabel,
} from '../utils/format.js';
import { B2bBuyersPanel } from './B2bBuyersPanel.js';
import { Icon } from './Icon.js';
import { MenuEditor } from './MenuEditor.js';
import { PhoneOrderForm } from './PhoneOrderForm.js';
import { QrSvg } from './QrSvg.js';

const NEXT: Record<ShopOrderStatusDto, readonly ShopOrderStatusDto[]> = {
  new: ['accepted', 'cancelled'],
  accepted: ['ready', 'cancelled'],
  ready: ['done', 'cancelled'],
  done: [],
  cancelled: [],
};

const STATUS_TONE: Record<ShopOrderStatusDto, string> = {
  new: 'bg-amber-50 text-amber-800 ring-amber-200',
  accepted: 'bg-sky-50 text-sky-800 ring-sky-200',
  ready: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
  done: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  cancelled: 'bg-slate-100 text-slate-600 ring-slate-200',
};

const EMPTY: AdminShopSettingsDto = {
  slug: '',
  title: '',
  phone: null,
  address: null,
  about: null,
  isEnabled: true,
};

/** The merchant's own courier for a delivery order (name and optional phone). */
const CourierField: React.FC<{
  readonly order: ShopOrderDto;
  readonly onSaved: (o: ShopOrderDto) => void;
  readonly onError: (message: string) => void;
}> = ({ order, onSaved, onError }) => {
  const [name, setName] = useState(order.courierName ?? '');
  const [phone, setPhone] = useState(order.courierPhone ?? '');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      const res = await adminApi.setShopOrderCourier(
        order.id,
        name.trim() ? { name: name.trim(), phone: phone.trim() || null } : null,
      );
      setLink(res.courierPath ? `${window.location.origin}${res.courierPath}` : null);
      onSaved(res.order);
    } catch (err) {
      onError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="courier-field">
      <input
        className="w-36 rounded-lg border border-slate-200 px-2 py-1 text-base"
        placeholder={t('admin.courier.name')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="w-40 rounded-lg border border-slate-200 px-2 py-1 text-base"
        placeholder={t('admin.courier.phone')}
        inputMode="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
      />
      <button type="button" className="btn btn-soft" disabled={busy} onClick={() => void save()}>
        {order.courierName ? t('admin.courier.newLink') : t('admin.courier.save')}
      </button>
      {link && (
        <div className="flex w-full flex-wrap items-center gap-2" data-testid="courier-link">
          <input
            className="min-w-0 flex-1 rounded-lg border border-slate-200 px-2 py-1 text-xs"
            readOnly
            value={link}
            aria-label={t('admin.courier.link')}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            type="button"
            className="btn btn-soft"
            onClick={() => void navigator.clipboard?.writeText(link).catch(() => undefined)}
          >
            {t('admin.courier.copy')}
          </button>
          <a
            className="btn btn-soft"
            href={`https://t.me/share/url?url=${encodeURIComponent(link)}`}
            target="_blank"
            rel="noreferrer"
          >
            {t('admin.courier.telegram')}
          </a>
          <span className="w-full text-xs text-slate-500">{t('admin.courier.linkHint')}</span>
        </div>
      )}
    </div>
  );
};

const isMeasured = (unit: string) => unit !== 'dona' && unit !== 'qadoq';

/** Stage 6: staff weigh the goods sold by measure; the order total follows the scale. */
const WeighField: React.FC<{
  readonly order: ShopOrderDto;
  readonly onSaved: (o: ShopOrderDto) => void;
  readonly onError: (message: string) => void;
}> = ({ order, onSaved, onError }) => {
  const measured = order.lines.filter((l) => l.id && isMeasured(l.unit));
  const [values, setValues] = useState<Record<string, string>>({});
  const [askCustomer, setAskCustomer] = useState(false);
  const [agreed, setAgreed] = useState(false);
  if (measured.length === 0) return null;
  const save = async () => {
    const lines = [];
    for (const l of measured) {
      const raw = values[l.id ?? ''];
      if (raw === undefined || raw.trim() === '') continue;
      const qty = textToMilli(raw);
      if (!qty) {
        onError(t('admin.weigh.bad'));
        return;
      }
      lines.push({ lineId: l.id ?? '', qty });
    }
    if (lines.length === 0) return;
    try {
      const res = await adminApi.weighShopOrder(order.id, lines, agreed);
      setAskCustomer(false);
      setAgreed(false);
      setValues({});
      onSaved(res.order);
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 409) {
        setAskCustomer(true);
        return;
      }
      onError(describeApiError(err));
    }
  };
  return (
    <div
      className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-sm"
      data-testid="weigh-field"
    >
      <span className="font-semibold">{t('admin.weigh.title')}</span>
      {measured.map((l) => (
        <label key={l.id} className="flex flex-wrap items-center gap-2">
          <span className="min-w-32">{l.name}</span>
          <input
            className="w-28 rounded-lg border border-slate-200 px-2 py-1 text-base"
            inputMode="decimal"
            placeholder={formatQty(l.qty)}
            value={values[l.id ?? ''] ?? ''}
            onChange={(e) => setValues((v) => ({ ...v, [l.id ?? '']: e.target.value }))}
          />
          <span className="text-slate-500">
            {unitLabel(l.unit)}
            {l.weighed && l.orderedQty
              ? ` · ${t('admin.weigh.ordered', { qty: formatQty(l.orderedQty) })}`
              : ''}
          </span>
        </label>
      ))}
      {askCustomer && (
        <label className="flex items-center gap-2 rounded-lg bg-amber-50 px-2 py-1 text-amber-900">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          {t('admin.weigh.over')}
        </label>
      )}
      <button type="button" className="btn btn-soft w-fit" onClick={() => void save()}>
        {t('admin.weigh.save')}
      </button>
    </div>
  );
};

/** What the courier reported from the phone: took the goods, handed over, cash. */
const CourierProgress: React.FC<{ readonly order: ShopOrderDto }> = ({ order }) => {
  if (!order.pickedUpAtMs && !order.deliveredAtMs && !order.cashCollected) return null;
  return (
    <p className="text-xs text-slate-600" data-testid="courier-progress">
      {order.pickedUpAtMs
        ? t('admin.courier.pickedAt', { time: formatDateTime(order.pickedUpAtMs) })
        : ''}
      {order.deliveredAtMs
        ? ` · ${t('admin.courier.deliveredAt', { time: formatDateTime(order.deliveredAtMs) })}`
        : ''}
      {order.cashCollected
        ? ` · ${t('admin.courier.cashCollected', { sum: formatSom(order.cashCollected) })}`
        : ''}
    </p>
  );
};

/**
 * V2 / F5 cabinet page "Onlayn do'kon": the shop link (with a QR to print), which products are on
 * sale online, and the orders customers placed.
 */
export const OnlineShopView: React.FC = () => {
  const [shop, setShop] = useState<AdminShopSettingsDto | null>(null);
  const [form, setForm] = useState<AdminShopSettingsDto>(EMPTY);
  const [products, setProducts] = useState<AdminShopProductDto[]>([]);
  const [menus, setMenus] = useState<ReadonlyMap<string, ShopProductMenuDto>>(new Map());
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [orders, setOrders] = useState<ShopOrderDto[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [phoneOrder, setPhoneOrder] = useState(false);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadOrders = useCallback(async () => {
    try {
      setOrders((await adminApi.getShopOrders(showAll ? 'all' : 'open')).orders);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, [showAll]);

  useEffect(() => {
    void (async () => {
      try {
        const [s, p, m] = await Promise.all([
          adminApi.getShop(),
          adminApi.getShopProducts(),
          adminApi.getShopMenus(),
        ]);
        setShop(s.shop);
        setForm(s.shop ?? EMPTY);
        setProducts(p.items);
        setMenus(new Map(m.menus.map((x) => [x.productId, x])));
      } catch (err) {
        setError(describeApiError(err));
      }
    })();
  }, []);

  useEffect(() => {
    void loadOrders();
    const timer = setInterval(() => void loadOrders(), 30_000);
    return () => clearInterval(timer);
  }, [loadOrders]);

  const link = shop ? `${window.location.origin}/s/${shop.slug}` : '';

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await adminApi.saveShop({
        slug: form.slug.trim().toLowerCase(),
        title: form.title.trim(),
        phone: form.phone ?? '',
        address: form.address ?? '',
        about: form.about ?? '',
        isEnabled: form.isEnabled,
      });
      setShop(res.shop);
      if (res.shop) setForm(res.shop);
      setSaved(true);
    } catch {
      setError(t('admin.shop.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const togglePublished = async (ids: readonly string[], isPublished: boolean) => {
    try {
      await adminApi.setShopProducts(ids, isPublished);
      setProducts((prev) =>
        prev.map((p) => (ids.includes(p.productId) ? { ...p, isPublished } : p)),
      );
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  const move = async (id: string, status: ShopOrderStatusDto) => {
    try {
      const res = await adminApi.setShopOrderStatus(id, status);
      setOrders((prev) => prev.map((o) => (o.id === id ? res.order : o)));
    } catch (err) {
      setError(describeApiError(err));
      void loadOrders();
    }
  };

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? products.filter((p) => p.name.toLowerCase().includes(q)) : products;
  }, [products, search]);
  const publishedCount = products.filter((p) => p.isPublished).length;

  const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="page-title">{t('admin.shop.title')}</h2>
        <p className="page-subtitle">{t('admin.shop.subtitle')}</p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card space-y-4 p-5 lg:col-span-2">
          <h3 className="text-base font-semibold text-slate-900">{t('admin.shop.settings')}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium text-slate-600">{t('admin.shop.name')}</span>
              <input
                className={input}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium text-slate-600">{t('admin.shop.slug')}</span>
              <div className="flex items-center rounded-lg border border-slate-300">
                <span className="pl-3 text-xs text-slate-400">/s/</span>
                <input
                  className="w-full rounded-lg px-1 py-2 text-sm outline-none"
                  value={form.slug}
                  onChange={(e) => setForm({ ...form, slug: e.target.value })}
                />
              </div>
              <span className="text-xs text-slate-400">{t('admin.shop.slugHint')}</span>
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium text-slate-600">{t('admin.shop.phone')}</span>
              <input
                className={input}
                value={form.phone ?? ''}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium text-slate-600">{t('admin.shop.address')}</span>
              <input
                className={input}
                value={form.address ?? ''}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </label>
            <label className="space-y-1 text-sm sm:col-span-2">
              <span className="font-medium text-slate-600">{t('admin.shop.about')}</span>
              <textarea
                className={input}
                rows={2}
                value={form.about ?? ''}
                onChange={(e) => setForm({ ...form, about: e.target.value })}
              />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={form.isEnabled}
              onChange={(e) => setForm({ ...form, isEnabled: e.target.checked })}
            />
            {t('admin.shop.enabled')}
          </label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void save()}
            >
              {t('admin.shop.save')}
            </button>
            {saved && <span className="text-sm text-emerald-700">{t('admin.shop.saved')}</span>}
          </div>
        </div>

        <div className="card flex flex-col items-center gap-3 p-5 text-center">
          <h3 className="text-base font-semibold text-slate-900">{t('admin.shop.link')}</h3>
          {shop && shop.isEnabled ? (
            <>
              <QrSvg text={link} label={t('admin.shop.link')} />
              <a
                href={link}
                target="_blank"
                rel="noreferrer"
                className="break-all text-sm font-semibold text-indigo-700"
              >
                {link}
              </a>
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => {
                  void navigator.clipboard?.writeText(link).then(() => setCopied(true));
                }}
              >
                <Icon name="receipt" className="h-4 w-4" />
                {copied ? t('admin.shop.copied') : t('admin.shop.copy')}
              </button>
              <p className="text-xs text-slate-500">{t('admin.shop.qrHint')}</p>
            </>
          ) : (
            <p className="text-sm text-slate-500">{t('admin.shop.linkOff')}</p>
          )}
        </div>
      </div>

      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
          <h3 className="text-base font-semibold text-slate-900">{t('admin.shop.orders')}</h3>
          <div className="flex items-center gap-2">
            {shop && (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="phone-order-open"
                onClick={() => setPhoneOrder(!phoneOrder)}
              >
                {t('admin.phoneOrder.open')}
              </button>
            )}
            <button type="button" className="btn btn-outline" onClick={() => setShowAll(!showAll)}>
              {showAll ? t('admin.shop.ordersOpen') : t('admin.shop.ordersAll')}
            </button>
            <button type="button" className="btn btn-soft" onClick={() => void loadOrders()}>
              <Icon name="refresh" className="h-4 w-4" />
              {t('admin.refresh')}
            </button>
          </div>
        </div>
        {phoneOrder && (
          <PhoneOrderForm
            products={products}
            onClose={() => setPhoneOrder(false)}
            onCreated={(o) => {
              setOrders((prev) => [o, ...prev]);
              setPhoneOrder(false);
            }}
          />
        )}
        {orders.length === 0 ? (
          <p className="px-6 py-8 text-center text-sm text-slate-500">{t('admin.shop.noOrders')}</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {orders.map((o) => (
              <div key={o.id} className="space-y-3 px-6 py-4" data-testid="shop-order">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <span className="text-base font-bold text-slate-900">#{o.orderNo}</span>
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${STATUS_TONE[o.status]}`}
                    >
                      {t(`admin.shop.status.${o.status}`)}
                    </span>
                    <span className="text-xs text-slate-500">{formatDateTime(o.createdAtMs)}</span>
                  </div>
                  <span className="text-base font-bold tabular-nums text-slate-900">
                    {formatSom(o.total)}
                  </span>
                </div>
                <div className="text-sm text-slate-700">
                  {o.channel === 'cabinet' && (
                    <span className="mr-1 rounded bg-slate-100 px-1.5 text-xs font-semibold text-slate-600">
                      {t('admin.phoneOrder.tag')}
                    </span>
                  )}
                  {o.b2bCompany && (
                    <span className="mr-1 rounded bg-indigo-50 px-1.5 text-xs font-semibold text-indigo-700">
                      {t('admin.b2b.orderTag', { company: o.b2bCompany })}
                    </span>
                  )}
                  <strong>{o.customerName}</strong> ·{' '}
                  <a className="text-indigo-700" href={`tel:${o.customerPhone}`}>
                    {o.customerPhone}
                  </a>{' '}
                  ·{' '}
                  {o.fulfilment === 'delivery'
                    ? `${t('admin.shop.delivery')}: ${o.address ?? ''}`
                    : t('admin.shop.pickup')}
                  {o.note && <div className="mt-1 text-slate-500">{o.note}</div>}
                  {o.minAge != null && (
                    <div className="mt-1 w-fit rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">
                      {t('admin.permits.ageBadge', { age: String(o.minAge) })}
                    </div>
                  )}
                  <div className="mt-1 text-xs text-slate-500">
                    {o.paymentMethod && t(`shop.public.pay.${o.paymentMethod}`)}
                    {o.deliveryFee && BigInt(o.deliveryFee) > 0n
                      ? ` · ${t('shop.public.deliveryFee')}: ${formatSom(o.deliveryFee)}`
                      : ''}
                  </div>
                </div>
                <ul className="space-y-0.5 text-sm text-slate-600">
                  {o.lines.map((l) => (
                    <li key={l.productId} className="flex justify-between gap-3">
                      <span>
                        {l.name} — {formatQty(l.qty)} {unitLabel(l.unit)}
                        {l.options && l.options.length > 0 && (
                          <span className="block text-xs text-slate-500">
                            {l.options.map((x) => x.name).join(', ')}
                          </span>
                        )}
                      </span>
                      <span className="tabular-nums">{formatSom(l.total)}</span>
                    </li>
                  ))}
                </ul>
                {NEXT[o.status].length > 0 && (
                  <WeighField
                    order={o}
                    onSaved={(next) =>
                      setOrders((prev) => prev.map((x) => (x.id === next.id ? next : x)))
                    }
                    onError={setError}
                  />
                )}
                {o.fulfilment === 'delivery' && <CourierProgress order={o} />}
                {o.fulfilment === 'delivery' && NEXT[o.status].length > 0 && (
                  <CourierField
                    order={o}
                    onSaved={(next) =>
                      setOrders((prev) => prev.map((x) => (x.id === next.id ? next : x)))
                    }
                    onError={setError}
                  />
                )}
                {NEXT[o.status].length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {NEXT[o.status].map((s) => (
                      <button
                        key={s}
                        type="button"
                        className={`btn ${s === 'cancelled' ? 'btn-outline' : 'btn-primary'}`}
                        onClick={() => void move(o.id, s)}
                      >
                        {t(`admin.shop.action.${s}`)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{t('admin.shop.products')}</h3>
            <p className="text-xs text-slate-500">
              {t('admin.shop.productsCount', {
                count: String(publishedCount),
                total: String(products.length),
              })}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              placeholder={t('admin.shop.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-soft"
              onClick={() =>
                void togglePublished(
                  visible.map((p) => p.productId),
                  true,
                )
              }
            >
              {t('admin.shop.publishAll')}
            </button>
          </div>
        </div>
        {visible.length === 0 ? (
          <p className="px-6 py-8 text-center text-sm text-slate-500">
            {t('admin.shop.noProducts')}
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th className="px-6 py-3">{t('admin.shop.onSale')}</th>
                <th className="px-3 py-3">{t('admin.shop.product')}</th>
                <th className="px-3 py-3 text-right">{t('admin.shop.price')}</th>
                <th className="px-3 py-3 text-right">{t('admin.shop.stock')}</th>
                <th className="px-6 py-3">{t('admin.menu.column')}</th>
              </tr>
            </thead>
            <tbody>
              {visible
                .map((p) => (
                  <tr key={p.productId}>
                    <td className="px-6 py-2.5">
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        checked={p.isPublished}
                        aria-label={p.name}
                        onChange={(e) => void togglePublished([p.productId], e.target.checked)}
                      />
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-800">{p.name}</div>
                      {p.category && <div className="text-xs text-slate-400">{p.category}</div>}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{formatSom(p.price)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {p.stock === null ? '∞' : `${formatQty(p.stock)} ${unitLabel(p.unit)}`}
                    </td>
                    <td className="px-6 py-2.5">
                      <button
                        type="button"
                        className="btn btn-soft"
                        data-testid={`menu-open-${p.productId}`}
                        onClick={() => setMenuOpen(menuOpen === p.productId ? null : p.productId)}
                      >
                        {(menus.get(p.productId)?.modifierGroups.length ?? 0) > 0
                          ? t('admin.menu.edit', {
                              count: String(menus.get(p.productId)?.modifierGroups.length ?? 0),
                            })
                          : t('admin.menu.add')}
                      </button>
                    </td>
                  </tr>
                ))
                .flatMap((row, i) => {
                  const p = visible[i];
                  if (p === undefined || menuOpen !== p.productId) return [row];
                  return [
                    row,
                    <tr key={`${p.productId}-menu`}>
                      <td colSpan={5} className="px-6 pb-4">
                        <MenuEditor
                          productId={p.productId}
                          menu={menus.get(p.productId) ?? null}
                          onSaved={(m) => setMenus((prev) => new Map(prev).set(p.productId, m))}
                        />
                      </td>
                    </tr>,
                  ];
                })}
            </tbody>
          </table>
        )}
      </div>

      {shop && <B2bBuyersPanel />}
    </div>
  );
};
