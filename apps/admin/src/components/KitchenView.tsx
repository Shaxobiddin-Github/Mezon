import type { ShopOrderDto, ShopProductMenuDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../api-client.js';
import { describeApiError, formatQty, unitLabel } from '../utils/format.js';

const POLL_MS = 10_000;

/** Minutes an order has waited, and whether it is past the slowest dish's preparation time. */
export function kitchenTimer(
  order: Pick<ShopOrderDto, 'createdAtMs' | 'lines'>,
  prepOf: (productId: string) => number | null,
  nowMs: number,
): { readonly waited: number; readonly late: boolean } {
  const waited = Math.max(0, Math.floor((nowMs - Number(order.createdAtMs)) / 60_000));
  const prep = order.lines.reduce((m, l) => Math.max(m, prepOf(l.productId) ?? 0), 0);
  return { waited, late: prep > 0 && waited > prep };
}

/**
 * Stage 5: the kitchen screen (a tablet on the wall). Accepted orders, oldest first, with dishes,
 * options and the note in big type; "Ready" moves the order on. Below, the stop list: an option
 * that ran out is switched off in one tap and disappears from the shop page.
 */
export const KitchenView: React.FC = () => {
  const [orders, setOrders] = useState<ShopOrderDto[]>([]);
  const [menus, setMenus] = useState<(ShopProductMenuDto & { productId: string })[]>([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const [o, m] = await Promise.all([adminApi.getShopOrders('open'), adminApi.getShopMenus()]);
      setOrders(o.orders);
      setMenus(m.menus);
      setNow(Date.now());
      setError(null);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, []);

  useEffect(() => {
    void load();
    void adminApi
      .getMerchantSettings()
      .then((r) =>
        setShowNew(r.settings.find((s) => s.key === 'shop.kitchen.show_new')?.value === true),
      )
      .catch(() => undefined);
    void adminApi
      .getShopProducts()
      .then((r) => setNames(new Map(r.items.map((p) => [p.productId, p.name]))))
      .catch(() => undefined);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const prepOf = (id: string) => menus.find((m) => m.productId === id)?.prepMinutes ?? null;
  const queue = orders
    .filter((o) => o.status === 'accepted' || (showNew && o.status === 'new'))
    .sort((a, b) => Number(BigInt(a.createdAtMs) - BigInt(b.createdAtMs)));

  const move = async (id: string, status: 'accepted' | 'ready') => {
    try {
      await adminApi.setShopOrderStatus(id, status);
      await load();
    } catch (err) {
      setError(describeApiError(err));
    }
  };
  const stop = async (productId: string, optionId: string, available: boolean) => {
    try {
      await adminApi.setMenuOptionAvailable(productId, optionId, available);
      await load();
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  return (
    <div className="flex flex-col gap-6" data-testid="kitchen-view">
      <header>
        <h1 className="text-2xl font-extrabold">{t('admin.kitchen.title')}</h1>
        <p className="text-sm text-slate-500">{t('admin.kitchen.subtitle')}</p>
      </header>
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {queue.length === 0 ? (
        <p className="rounded-xl bg-white p-8 text-center text-slate-500 ring-1 ring-slate-200">
          {t('admin.kitchen.empty')}
        </p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {queue.map((o) => {
            const timer = kitchenTimer(o, prepOf, now);
            return (
              <article
                key={o.id}
                className={`flex flex-col gap-3 rounded-2xl bg-white p-4 ring-2 ${timer.late ? 'ring-red-400' : o.status === 'new' ? 'ring-amber-300' : 'ring-slate-200'}`}
                data-testid={`kitchen-order-${o.orderNo}`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-2xl font-extrabold">№{o.orderNo}</span>
                  <span
                    className={`text-sm font-bold ${timer.late ? 'text-red-600' : 'text-slate-500'}`}
                  >
                    {t('admin.kitchen.waited', { min: String(timer.waited) })}
                  </span>
                </div>
                <ul className="flex flex-col gap-2 text-lg">
                  {o.lines.map((l, i) => (
                    <li key={`${l.productId}-${i}`}>
                      <span className="font-bold">
                        {formatQty(l.qty)} {unitLabel(l.unit)} · {l.name}
                      </span>
                      {l.options && l.options.length > 0 && (
                        <span className="block text-base text-indigo-700">
                          {l.options.map((x) => x.name).join(', ')}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                {o.note && <p className="rounded-lg bg-amber-50 px-3 py-2 text-base">«{o.note}»</p>}
                <p className="text-sm text-slate-500">
                  {o.fulfilment === 'delivery'
                    ? t('admin.kitchen.delivery')
                    : t('admin.kitchen.pickup')}
                </p>
                {o.status === 'new' ? (
                  <button
                    type="button"
                    className="btn btn-soft h-12 text-base"
                    onClick={() => void move(o.id, 'accepted')}
                  >
                    {t('admin.kitchen.accept')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary h-12 text-base"
                    data-testid={`kitchen-ready-${o.orderNo}`}
                    onClick={() => void move(o.id, 'ready')}
                  >
                    {t('admin.kitchen.ready')}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      {menus.some((m) => m.modifierGroups.length > 0) && (
        <section className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
          <h2 className="mb-1 text-lg font-bold">{t('admin.kitchen.stopList')}</h2>
          <p className="mb-3 text-sm text-slate-500">{t('admin.kitchen.stopHint')}</p>
          <div className="flex flex-col gap-3">
            {menus
              .filter((m) => m.modifierGroups.length > 0)
              .map((m) => (
                <div key={m.productId}>
                  <p className="text-sm font-semibold">{names.get(m.productId) ?? m.productId}</p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {m.modifierGroups.flatMap((g) =>
                      g.options.map((x) => (
                        <button
                          key={`${g.id}-${x.id}`}
                          type="button"
                          aria-pressed={!x.available}
                          className={`rounded-full px-3 py-1 text-sm ring-1 ${x.available ? 'text-slate-700 ring-slate-200' : 'bg-red-50 text-red-700 line-through ring-red-200'}`}
                          onClick={() => void stop(m.productId, x.id, !x.available)}
                        >
                          {x.name}
                        </button>
                      )),
                    )}
                  </div>
                </div>
              ))}
          </div>
        </section>
      )}
    </div>
  );
};
