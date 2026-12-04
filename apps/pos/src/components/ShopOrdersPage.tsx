import type { HubShopOrderDto, HubShopOrdersViewDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { formatMilliToQtyString, formatTiyinToSom } from '@mezon/ui';
import { useCallback, useEffect, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { Icon } from './Icon.js';

type Status = HubShopOrderDto['status'];
type Step = 'accepted' | 'ready' | 'done' | 'cancelled';

/** The forward steps a cashier may press on an order (cancel is offered until it is closed). */
export function nextSteps(status: Status): readonly Step[] {
  if (status === 'new') return ['accepted', 'cancelled'];
  if (status === 'accepted') return ['ready', 'cancelled'];
  if (status === 'ready') return ['done', 'cancelled'];
  return [];
}

/** Open orders first (newest on top), closed ones after them. */
export function sortShopOrders(orders: readonly HubShopOrderDto[]): HubShopOrderDto[] {
  const open = (o: HubShopOrderDto) => (o.status === 'done' || o.status === 'cancelled' ? 1 : 0);
  return [...orders].sort(
    (a, b) => open(a) - open(b) || Number(BigInt(b.createdAtMs) - BigInt(a.createdAtMs)),
  );
}

const POLL_MS = 10_000;

/** "1,25" or "1.25" kg → "1250" milli-units; null when not a positive number. */
export function weightToMilli(text: string): string | null {
  const v = text.trim().replace(',', '.');
  if (!/^\d{1,6}(\.\d{1,3})?$/.test(v)) return null;
  const [w = '0', f = ''] = v.split('.');
  const milli = BigInt(w) * 1000n + BigInt(f.padEnd(3, '0'));
  return milli > 0n ? milli.toString() : null;
}

const isMeasured = (unit: string) => unit !== 'dona' && unit !== 'qadoq';
const STATUS_TONE: Record<Status, string> = {
  new: 'warning',
  accepted: 'info',
  ready: 'info',
  done: 'success',
  cancelled: 'danger',
};
const som = (v: string) => `${formatTiyinToSom(v)} ${t('common.currency')}`;

function clock(ms: string | null): string {
  if (ms === null) return '—';
  const d = new Date(Number(ms));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Stage 4: the branch's online and phone orders at the kassa. The list comes from the hub, which
 * keeps the last copy when the internet is down; pressed steps wait there and go out later.
 * "To the cart" puts the goods into the current sale, so stock and the receipt work as usual.
 */
export function ShopOrdersPage(props: {
  readonly api: HubApiClient;
  readonly onLoadToCart: (order: HubShopOrderDto) => Promise<void>;
  readonly onError: (err: unknown) => void;
}) {
  const { api, onLoadToCart, onError } = props;
  const [view, setView] = useState<HubShopOrdersViewDto | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [courierFor, setCourierFor] = useState<string | null>(null);
  const [courierName, setCourierName] = useState('');
  const [courierPhone, setCourierPhone] = useState('');
  const [weighFor, setWeighFor] = useState<string | null>(null);
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [allowOver, setAllowOver] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      try {
        setView(await api.getShopOrders(refresh));
      } catch (err) {
        onError(err);
      }
    },
    [api, onError],
  );

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [load]);

  const run = async (orderId: string, fn: () => Promise<HubShopOrdersViewDto | void>) => {
    setBusy(orderId);
    try {
      const next = await fn();
      if (next) setView(next);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(null);
    }
  };

  const saveCourier = (orderId: string) =>
    run(orderId, async () => {
      const name = courierName.trim();
      const phone = courierPhone.replace(/[\s()-]/g, '');
      const res = await api.setShopOrderCourier(
        orderId,
        name.length < 2 ? null : { name, ...(phone.length > 0 ? { phone } : {}) },
      );
      setCourierFor(null);
      return res;
    });

  const saveWeights = (o: HubShopOrderDto) =>
    run(o.id, async () => {
      const lines = o.lines.flatMap((l) => {
        const qty = l.id ? weightToMilli(weights[l.id] ?? '') : null;
        return l.id && qty ? [{ lineId: l.id, qty }] : [];
      });
      if (lines.length === 0) return undefined;
      const res = await api.weighShopOrder(o.id, lines, allowOver);
      setWeighFor(null);
      setWeights({});
      setAllowOver(false);
      return res;
    });

  const orders = view ? sortShopOrders(view.orders) : [];

  return (
    <section className="pos-page" data-testid="shop-orders-page">
      <header className="pos-page-header">
        <div>
          <h2 className="pos-page-title pos-title-icon">
            <Icon name="cloud" />
            {t('shopOrders.title')}
          </h2>
          <p className="pos-page-subtitle">{t('shopOrders.subtitle')}</p>
        </div>
        <button
          type="button"
          className="pos-btn"
          data-testid="shop-orders-refresh"
          onClick={() => void load(true)}
        >
          <Icon name="refresh" />
          {t('shopOrders.refresh')}
        </button>
      </header>

      {view !== null && view.state === 'ok' && !view.online && (
        <p className="pos-shop-orders-offline" data-testid="shop-orders-offline">
          {t('shopOrders.offline', { time: clock(view.fetchedAtMs) })}
          {view.pendingSteps > 0 && ` ${t('shopOrders.pending', { count: view.pendingSteps })}`}
        </p>
      )}
      {view !== null && view.dropped.length > 0 && (
        <div className="pos-shop-orders-dropped" data-testid="shop-orders-dropped">
          <span>{t('shopOrders.dropped', { count: view.dropped.length })}</span>
          <button
            type="button"
            className="pos-btn"
            onClick={() =>
              void api
                .clearDroppedShopOrderSteps()
                .then(() => load())
                .catch(onError)
            }
          >
            {t('shopOrders.droppedOk')}
          </button>
        </div>
      )}

      {view === null ? null : view.state === 'unpaired' ? (
        <p className="pos-empty" data-testid="shop-orders-unpaired">
          {t('shopOrders.unpaired')}
        </p>
      ) : view.state === 'off' ? (
        <p className="pos-empty" data-testid="shop-orders-off">
          {t('shopOrders.off')}
        </p>
      ) : orders.length === 0 ? (
        <p className="pos-empty" data-testid="shop-orders-empty">
          {t('shopOrders.empty')}
        </p>
      ) : (
        <div className="pos-shop-orders-list">
          {orders.map((o) => (
            <article
              key={o.id}
              className={`pos-card pos-shop-order ${o.status === 'new' ? 'pos-shop-order-new' : ''}`}
              data-testid={`shop-order-${o.orderNo}`}
            >
              <div className="pos-shop-order-head">
                <strong>№{o.orderNo}</strong>
                <span className={`pos-badge pos-badge-${STATUS_TONE[o.status]}`}>
                  {t(`shopOrders.status.${o.status}`)}
                </span>
                {o.pending && (
                  <span className="pos-badge pos-badge-warning" data-testid="shop-order-pending">
                    {t('shopOrders.notSent')}
                  </span>
                )}
                <span className="pos-muted pos-small">{clock(o.createdAtMs)}</span>
              </div>
              <div className="pos-small">
                {o.customerName} · {o.customerPhone}
              </div>
              <div className="pos-small pos-muted">
                {o.fulfilment === 'delivery'
                  ? `${t('shopOrders.delivery')}: ${o.address ?? ''}`
                  : t('shopOrders.pickup')}
                {o.paymentMethod ? ` · ${t(`shopOrders.pay.${o.paymentMethod}`)}` : ''}
              </div>
              {o.b2bCompany && (
                <div className="pos-small" data-testid="shop-order-b2b">
                  <strong>{t('shopOrders.b2b', { company: o.b2bCompany })}</strong>
                  {o.paymentMethod === 'credit' ? ` · ${t('shopOrders.creditHint')}` : ''}
                </div>
              )}
              {o.note && <div className="pos-small">«{o.note}»</div>}
              {o.minAge != null && (
                <div className="shop-order-age" data-testid="shop-order-age">
                  {t('shopOrders.age', { age: String(o.minAge) })}
                </div>
              )}
              <ul className="pos-shop-order-lines">
                {o.lines.map((l, i) => (
                  <li key={`${l.productId}-${String(i)}`}>
                    <span>
                      {l.name}
                      {l.options && l.options.length > 0 && (
                        <span className="pos-muted pos-small pos-shop-order-options">
                          {l.options.map((x) => x.name).join(', ')}
                        </span>
                      )}
                    </span>
                    <span className="pos-muted">
                      {formatMilliToQtyString(l.qty)} {l.unit}
                      {l.weighed && l.orderedQty
                        ? ` (${t('shopOrders.ordered', { qty: formatMilliToQtyString(l.orderedQty) })})`
                        : ''}
                    </span>
                    <span className="pos-num">{som(l.total)}</span>
                  </li>
                ))}
              </ul>
              <div className="pos-shop-order-total">
                {o.deliveryFee && o.deliveryFee !== '0' && (
                  <span className="pos-muted pos-small">
                    {t('shopOrders.deliveryFee')}: {som(o.deliveryFee)}
                  </span>
                )}
                <strong>{som(o.total)}</strong>
              </div>
              {(o.courierName || o.courierLink) && (
                <div className="pos-small" data-testid="shop-order-courier">
                  {t('shopOrders.courier')}: {o.courierName ?? '—'}
                  {o.courierPhone ? `, ${o.courierPhone}` : ''}
                  {o.deliveredAtMs
                    ? ` · ${t('shopOrders.delivered', { time: clock(o.deliveredAtMs) })}`
                    : ''}
                  {o.courierLink && (
                    <input
                      className="pos-input pos-shop-order-link"
                      readOnly
                      value={o.courierLink}
                      onFocus={(e) => e.currentTarget.select()}
                      aria-label={t('shopOrders.courierLink')}
                    />
                  )}
                </div>
              )}
              {weighFor === o.id && (
                <div className="pos-shop-order-courier-form" data-testid="shop-order-weigh">
                  {o.lines
                    .filter((l) => l.id && isMeasured(l.unit))
                    .map((l) => (
                      <input
                        key={l.id}
                        className="pos-input"
                        inputMode="decimal"
                        placeholder={`${l.name}, ${l.unit}`}
                        value={weights[l.id ?? ''] ?? ''}
                        onChange={(e) =>
                          setWeights((w) => ({ ...w, [l.id ?? '']: e.target.value }))
                        }
                      />
                    ))}
                  <label className="pos-small">
                    <input
                      type="checkbox"
                      checked={allowOver}
                      onChange={(e) => setAllowOver(e.target.checked)}
                    />{' '}
                    {t('shopOrders.allowOver')}
                  </label>
                  <button
                    type="button"
                    className="pos-btn pos-btn-primary"
                    disabled={busy === o.id}
                    onClick={() => void saveWeights(o)}
                  >
                    {t('shopOrders.save')}
                  </button>
                </div>
              )}
              {courierFor === o.id && (
                <div className="pos-shop-order-courier-form">
                  <input
                    className="pos-input"
                    placeholder={t('shopOrders.courierName')}
                    value={courierName}
                    onChange={(e) => setCourierName(e.target.value)}
                  />
                  <input
                    className="pos-input"
                    placeholder={t('shopOrders.courierPhone')}
                    value={courierPhone}
                    onChange={(e) => setCourierPhone(e.target.value)}
                  />
                  <button
                    type="button"
                    className="pos-btn pos-btn-primary"
                    disabled={busy === o.id}
                    onClick={() => void saveCourier(o.id)}
                  >
                    {t('shopOrders.save')}
                  </button>
                </div>
              )}
              <div className="pos-shop-order-actions">
                {nextSteps(o.status).map((step) => (
                  <button
                    key={step}
                    type="button"
                    className={`pos-btn ${step === 'cancelled' ? '' : 'pos-btn-primary'}`}
                    data-testid={`shop-order-${o.orderNo}-${step}`}
                    disabled={busy === o.id}
                    onClick={() => void run(o.id, () => api.setShopOrderStatus(o.id, step))}
                  >
                    {t(`shopOrders.step.${step}`)}
                  </button>
                ))}
                {o.status !== 'done' && o.status !== 'cancelled' && (
                  <>
                    <button
                      type="button"
                      className="pos-btn"
                      data-testid={`shop-order-${o.orderNo}-cart`}
                      disabled={busy === o.id}
                      onClick={() => void run(o.id, () => onLoadToCart(o))}
                    >
                      {t('shopOrders.toCart')}
                    </button>
                    {o.lines.some((l) => l.id && isMeasured(l.unit)) && (
                      <button
                        type="button"
                        className="pos-btn"
                        data-testid={`shop-order-${o.orderNo}-weigh`}
                        onClick={() => setWeighFor(weighFor === o.id ? null : o.id)}
                      >
                        {t('shopOrders.weigh')}
                      </button>
                    )}
                    {o.fulfilment === 'delivery' && (
                      <button
                        type="button"
                        className="pos-btn"
                        onClick={() => {
                          setCourierFor(courierFor === o.id ? null : o.id);
                          setCourierName(o.courierName ?? '');
                          setCourierPhone(o.courierPhone ?? '');
                        }}
                      >
                        {t('shopOrders.setCourier')}
                      </button>
                    )}
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
