import type { ShopCourierEventKindDto, ShopCourierOrderResponseDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatDateTime, formatQty, formatSom, unitLabel } from '../../utils/format.js';
import { ShopIcon } from '../shop/ShopIcon.js';
import {
  type CourierState,
  EMPTY_COURIER_STATE,
  addStep,
  doneKinds,
  sendQueue,
  uuidV7,
} from './courier-queue.js';

const RETRY_MS = 30_000;
const MAP_SEARCH = 'https://yandex.uz/maps/?text=';

function load(key: string): CourierState {
  try {
    const raw = localStorage.getItem(key);
    return raw
      ? ({ ...EMPTY_COURIER_STATE, ...JSON.parse(raw) } as CourierState)
      : EMPTY_COURIER_STATE;
  } catch {
    return EMPTY_COURIER_STATE;
  }
}

function save(key: string, state: CourierState): void {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Private mode or full storage: the page still works while it stays open.
  }
}

const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/**
 * Stage 4: the merchant's own courier opens this link on the phone (no app, no login). The order
 * and every pressed step are kept in the phone; steps go to the server when the internet is
 * there and are stored once even if sent again, so a courier in a dead zone just keeps working.
 */
export const CourierPage: React.FC<{
  readonly slug: string;
  readonly orderId: string;
  readonly token: string;
}> = ({ slug, orderId, token }) => {
  const key = `guzar.courier.${orderId}`;
  const base = `/api/v1/public/shops/${encodeURIComponent(slug)}/courier/${encodeURIComponent(orderId)}`;
  const q = `?t=${encodeURIComponent(token)}`;
  const [state, setState] = useState<CourierState>(() => load(key));
  const [online, setOnline] = useState(true);
  const [gone, setGone] = useState(false);
  const [cash, setCash] = useState('');
  const [failNote, setFailNote] = useState('');
  const sending = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const update = useCallback(
    (next: CourierState) => {
      stateRef.current = next;
      setState(next);
      save(key, next);
    },
    [key],
  );

  const sync = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      const res = await sendQueue(stateRef.current, `${base}/events${q}`, fetch);
      if (res.kind === 'gone') {
        setGone(true);
        return;
      }
      setOnline(res.kind === 'sent');
      if (res.kind !== 'sent') return;
      update(res.state);
      if (res.state.queue.length === 0) {
        const r = await fetch(`${base}${q}`).catch(() => null);
        if (r?.status === 404) setGone(true);
        if (r?.ok) {
          update({ ...stateRef.current, view: (await r.json()) as ShopCourierOrderResponseDto });
        }
        setOnline(r?.ok === true);
      }
    } finally {
      sending.current = false;
    }
  }, [base, q, update]);

  useEffect(() => {
    void sync();
    const timer = setInterval(() => void sync(), RETRY_MS);
    const back = () => void sync();
    window.addEventListener('online', back);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', back);
    };
  }, [sync]);

  const press = (kind: ShopCourierEventKindDto, extra: { amount?: string; note?: string } = {}) => {
    update(
      addStep(stateRef.current, {
        id: uuidV7(Date.now(), randomBytes),
        kind,
        atMs: Date.now(),
        ...extra,
      }),
    );
    void sync();
  };

  const view = state.view;
  if (gone) {
    return (
      <main className="mx-auto max-w-md p-6 text-center" data-testid="courier-gone">
        <p className="text-lg font-bold">{t('courier.gone')}</p>
      </main>
    );
  }
  if (view === null) {
    return (
      <main
        className="mx-auto max-w-md p-6 text-center text-slate-500"
        data-testid="courier-loading"
      >
        {online ? t('courier.loading') : t('courier.firstOffline')}
      </main>
    );
  }
  const o = view.order;
  const done = doneKinds(state);
  const closed = o.status === 'done' || o.status === 'cancelled';
  const cashDue = o.paymentMethod === undefined || o.paymentMethod === 'cash';
  // Stage 8: 18+ goods are handed over only after the courier checked a document.
  const ageCheck = view.ageCheckRequired === true && (o.minAge ?? null) !== null;

  return (
    <main className="mx-auto flex max-w-md flex-col gap-3 p-4" data-testid="courier-page">
      <header className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs text-slate-500">{view.shopTitle}</p>
          <h1 className="text-xl font-extrabold">
            {t('courier.order', { no: String(o.orderNo) })}
          </h1>
        </div>
        <span
          className={`rounded-full px-3 py-1 text-xs font-bold ${online ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}
          data-testid="courier-online"
        >
          {online ? t('courier.online') : t('courier.offline')}
        </span>
      </header>

      {state.queue.length > 0 && (
        <p
          className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900"
          data-testid="courier-queue"
        >
          {t('courier.queued', { count: String(state.queue.length) })}
        </p>
      )}
      {o.status === 'cancelled' && (
        <p className="rounded-xl bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
          {t('courier.cancelled')}
        </p>
      )}

      <section className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
        <p className="font-bold">{o.customerName}</p>
        <a className="mt-1 flex items-center gap-2 text-indigo-700" href={`tel:${o.customerPhone}`}>
          <ShopIcon name="phone" />
          {o.customerPhone}
        </a>
        {o.address && (
          <a
            className="mt-1 flex items-center gap-2 text-indigo-700"
            href={`${MAP_SEARCH}${encodeURIComponent(o.address)}`}
            target="_blank"
            rel="noreferrer"
          >
            <ShopIcon name="pin" />
            {o.address}
          </a>
        )}
        {o.note && <p className="mt-2 text-sm text-slate-600">«{o.note}»</p>}
        <ul className="mt-3 space-y-1 text-sm">
          {o.lines.map((l) => (
            <li key={l.productId} className="flex justify-between gap-3">
              <span>
                {l.name} — {formatQty(l.qty)} {unitLabel(l.unit)}
              </span>
              <span className="tabular-nums">{formatSom(l.total)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 flex justify-between text-base font-extrabold">
          <span>{cashDue ? t('courier.toCollect') : t('courier.total')}</span>
          <span className="tabular-nums">{formatSom(o.total)}</span>
        </p>
        {view.shopPhone && (
          <a className="mt-2 block text-sm text-slate-500" href={`tel:${view.shopPhone}`}>
            {t('courier.callShop', { phone: view.shopPhone })}
          </a>
        )}
      </section>

      {!closed && (
        <section className="flex flex-col gap-2">
          <button
            type="button"
            className="btn btn-primary"
            disabled={done.has('picked_up')}
            data-testid="courier-picked"
            onClick={() => press('picked_up')}
          >
            {done.has('picked_up') ? t('courier.pickedDone') : t('courier.picked')}
          </button>
          {cashDue && !done.has('cash_collected') && (
            <div className="flex gap-2">
              <input
                className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-base"
                inputMode="numeric"
                placeholder={formatSom(o.total)}
                aria-label={t('courier.cashAmount')}
                value={cash}
                onChange={(e) => setCash(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-soft"
                data-testid="courier-cash"
                onClick={() => {
                  const som = cash.replace(/\D/g, '');
                  press('cash_collected', {
                    amount: som === '' ? o.total : (BigInt(som) * 100n).toString(),
                  });
                }}
              >
                {t('courier.cash')}
              </button>
            </div>
          )}
          {ageCheck && (
            <button
              type="button"
              className="btn btn-soft"
              disabled={done.has('age_checked')}
              data-testid="courier-age"
              onClick={() => press('age_checked')}
            >
              {done.has('age_checked')
                ? t('courier.ageDone')
                : t('courier.age', { age: String(o.minAge ?? 18) })}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={done.has('delivered') || (ageCheck && !done.has('age_checked'))}
            data-testid="courier-delivered"
            onClick={() => press('delivered')}
          >
            {done.has('delivered') ? t('courier.deliveredDone') : t('courier.delivered')}
          </button>
          <div className="flex gap-2">
            <input
              className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-base"
              placeholder={t('courier.failReason')}
              value={failNote}
              onChange={(e) => setFailNote(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-soft"
              data-testid="courier-failed"
              onClick={() => {
                press('failed', { note: failNote });
                setFailNote('');
              }}
            >
              {t('courier.failed')}
            </button>
          </div>
        </section>
      )}

      {view.events.length > 0 && (
        <section className="text-sm text-slate-600">
          <p className="font-semibold">{t('courier.history')}</p>
          <ul className="mt-1 space-y-0.5">
            {view.events.map((e) => (
              <li key={e.id}>
                {formatDateTime(e.happenedAtMs)} · {t(`courier.event.${e.kind}`)}
                {e.amount ? ` · ${formatSom(e.amount)}` : ''}
                {e.note ? ` · ${e.note}` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
};
