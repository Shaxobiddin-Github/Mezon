import type { ShopOrderDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React from 'react';
import { formatDateTime, formatSom } from '../../utils/format.js';
import { ShopIcon, type ShopIconName } from './ShopIcon.js';

const STEPS: readonly {
  readonly key: 'new' | 'accepted' | 'ready' | 'done';
  readonly icon: ShopIconName;
}[] = [
  { key: 'new', icon: 'clock' },
  { key: 'accepted', icon: 'check' },
  { key: 'ready', icon: 'box' },
  { key: 'done', icon: 'bag' },
];

/** C33: the shopper's last order and how far it has gone (refreshed by the page). */
export const OrderTracker: React.FC<{
  readonly order: ShopOrderDto;
  readonly shopPhone: string | null;
  readonly onHide: () => void;
}> = ({ order, shopPhone, onHide }) => {
  const reached = STEPS.findIndex((s) => s.key === order.status);
  const closed = order.status === 'done' || order.status === 'cancelled';
  return (
    <section
      className="overflow-hidden rounded-3xl bg-white shadow-sm ring-1 ring-slate-200/70"
      data-testid="shop-order-status"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div>
          <p className="text-base font-bold text-slate-900">
            {t('shop.public.yourOrder', { no: String(order.orderNo) })}
          </p>
          <p className="text-xs text-slate-500">
            {formatDateTime(order.createdAtMs)} ·{' '}
            {t('shop.public.productsCount', { count: String(order.lines.length) })} ·{' '}
            {t(`shop.public.${order.fulfilment}`)}
          </p>
        </div>
        <span className="text-lg font-extrabold text-slate-900 tabular-nums">
          {formatSom(order.total)}
        </span>
      </div>
      <div className="px-4 py-4 sm:px-5">
        {order.lines.some((l) => l.weighed) && order.status !== 'cancelled' && (
          <p
            className="mb-3 rounded-xl bg-sky-50 px-3 py-2 text-sm text-sky-800"
            data-testid="shop-order-weighed"
          >
            {t('shop.public.weighed', { total: formatSom(order.total) })}
          </p>
        )}
        {order.status === 'cancelled' ? (
          <p className="rounded-xl bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
            {t('shop.public.status.cancelled')}
          </p>
        ) : (
          <ol className="grid grid-cols-4">
            {STEPS.map((s, i) => {
              const done = i <= reached;
              return (
                <li key={s.key} className="relative flex flex-col items-center gap-1.5 text-center">
                  {i > 0 && (
                    <span
                      className={`absolute right-1/2 top-[18px] h-0.5 w-full -translate-y-1/2 ${i <= reached ? 'bg-indigo-500' : 'bg-slate-200'}`}
                    />
                  )}
                  <span
                    className={`relative z-10 grid h-9 w-9 place-items-center rounded-full ring-4 ring-white ${
                      done ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-400'
                    } ${i === reached && !closed ? 'animate-pulse' : ''}`}
                  >
                    <ShopIcon name={s.icon} className="h-4 w-4" />
                  </span>
                  <span
                    className={`text-[11px] font-semibold leading-tight ${done ? 'text-slate-900' : 'text-slate-400'}`}
                  >
                    {t(`shop.public.status.${s.key}`)}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        {order.courierName && !closed && (
          <p
            className="mt-4 rounded-xl bg-indigo-50 px-3 py-2 text-sm text-indigo-900"
            data-testid="shop-courier"
          >
            {t('shop.public.courier', { name: order.courierName })}
            {order.courierPhone && (
              <>
                {' · '}
                <a className="font-semibold underline" href={`tel:${order.courierPhone}`}>
                  {order.courierPhone}
                </a>
              </>
            )}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {shopPhone && (
            <a
              href={`tel:${shopPhone.replace(/[^\d+]/g, '')}`}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-200"
            >
              <ShopIcon name="phone" className="h-4 w-4" />
              {t('shop.public.call')}
            </a>
          )}
          {closed && (
            <button
              type="button"
              className="rounded-xl px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
              onClick={onHide}
            >
              {t('shop.public.hideOrder')}
            </button>
          )}
        </div>
      </div>
    </section>
  );
};
