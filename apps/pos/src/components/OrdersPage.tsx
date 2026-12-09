import type { OrderDto, ProductSummaryDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { formatMilliToQtyString, formatTiyinToSom } from '@mezon/ui';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { generateBrowserUuidV7 } from '../utils/browser-uuid.js';
import { describeHubError } from '../utils/error-text.js';
import {
  ORDER_PAY_METHODS,
  type OrderPayMethod,
  type OrderPaymentRow,
  type OrderRow,
  orderRequest,
  paymentRow,
  rowForTiyin,
} from '../utils/order-form.js';
import { Icon } from './Icon.js';

type View = 'open' | 'done';

function som(tiyin: string | bigint): string {
  return `${formatTiyinToSom(typeof tiyin === 'bigint' ? tiyin : BigInt(tiyin))} ${t('common.currency')}`;
}

function day(ms: string | null): string {
  if (ms === null) return '—';
  const d = new Date(Number(ms));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear())}`;
}

const STATUS_TONE: Readonly<Record<OrderDto['status'], string>> = {
  draft: 'warning',
  confirmed: 'warning',
  ready: 'success',
  delivered: 'success',
  cancelled: 'danger',
};

function Field(props: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="pos-form-group">
      <label className="pos-form-label" htmlFor={props.id}>
        {props.label}
      </label>
      {props.children}
    </div>
  );
}

/**
 * C39: customer orders taken ahead (a cake, a big batch): the order with an advance, "ready",
 * and handing it over, which becomes a normal sale with the advance counted in.
 */
export function OrdersPage(props: {
  readonly api: HubApiClient;
  readonly onError: (err: unknown) => void;
}) {
  const { api, onError } = props;
  const [view, setView] = useState<View>('open');
  const [orders, setOrders] = useState<readonly OrderDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.listOrders();
      setOrders(res.orders);
    } catch (err) {
      onError(err);
    }
  }, [api, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = orders.filter((o) =>
    view === 'open'
      ? o.status === 'draft' || o.status === 'confirmed' || o.status === 'ready'
      : o.status === 'delivered' || o.status === 'cancelled',
  );
  const selected = orders.find((o) => o.id === selectedId) ?? null;

  const changed = (message: string, order?: OrderDto) => {
    setNotice(message);
    if (order) setSelectedId(order.id);
    void load();
  };

  return (
    <section className="pos-page" data-testid="orders-page">
      <header className="pos-page-header">
        <div>
          <h2 className="pos-page-title pos-title-icon">
            <Icon name="clock" />
            {t('buyurtma.title')}
          </h2>
          <p className="pos-page-subtitle">{t('buyurtma.subtitle')}</p>
        </div>
        <div className="pos-toolbar-row">
          <div className="pos-segmented" role="tablist">
            {(['open', 'done'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={view === k}
                className={view === k ? 'pos-segmented-active' : ''}
                data-testid={`buyurtma-tab-${k}`}
                onClick={() => {
                  setCreating(false);
                  setView(k);
                }}
              >
                {t(`buyurtma.view.${k}`)}
              </button>
            ))}
          </div>
          {!creating && (
            <button
              type="button"
              className="pos-btn pos-btn-primary pos-title-icon"
              data-testid="buyurtma-new-btn"
              onClick={() => {
                setNotice(null);
                setCreating(true);
              }}
            >
              <Icon name="plus" />
              {t('buyurtma.new')}
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div className="pos-success-banner" role="status" data-testid="buyurtma-notice">
          {notice}
        </div>
      )}

      {creating ? (
        <NewOrder
          api={api}
          onCancel={() => setCreating(false)}
          onCreated={(o) => {
            setCreating(false);
            setView('open');
            changed(t('buyurtma.created', { code: o.orderCode, total: som(o.totalAmount) }), o);
          }}
        />
      ) : (
        <div className="pos-split">
          <div className="pos-card pos-card-flush">
            {shown.length === 0 ? (
              <p className="pos-empty" data-testid="buyurtma-empty">
                {t('buyurtma.empty')}
              </p>
            ) : (
              <table className="pos-table" data-testid="buyurtma-table">
                <thead>
                  <tr>
                    <th>{t('buyurtma.col.code')}</th>
                    <th>{t('buyurtma.col.customer')}</th>
                    <th>{t('buyurtma.col.due')}</th>
                    <th className="pos-num">{t('buyurtma.col.total')}</th>
                    <th className="pos-num">{t('buyurtma.col.left')}</th>
                    <th>{t('buyurtma.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((o) => (
                    <tr
                      key={o.id}
                      className={`pos-row-click ${selectedId === o.id ? 'pos-cart-row-selected' : ''}`}
                      data-testid={`buyurtma-row-${o.customerName}`}
                      onClick={() => setSelectedId(o.id)}
                    >
                      <td>
                        <strong>{o.orderCode}</strong>
                      </td>
                      <td>{o.customerName}</td>
                      <td className="pos-muted">{day(o.dueAtMs)}</td>
                      <td className="pos-num">{som(o.totalAmount)}</td>
                      <td className="pos-num">
                        <strong>{som(o.remainingToPay)}</strong>
                      </td>
                      <td>
                        <span className={`pos-badge pos-badge-${STATUS_TONE[o.status]}`}>
                          {t(`buyurtma.status.${o.status}`)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="pos-card">
            {selected === null ? (
              <p className="pos-empty">{t('buyurtma.pick')}</p>
            ) : (
              <OrderDetail key={selected.id} api={api} order={selected} onChanged={changed} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function OrderDetail(props: {
  readonly api: HubApiClient;
  readonly order: OrderDto;
  readonly onChanged: (message: string, order?: OrderDto) => void;
}) {
  const { api, order: o } = props;
  const [method, setMethod] = useState<OrderPayMethod>('cash');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = o.status === 'draft' || o.status === 'confirmed' || o.status === 'ready';
  const left = BigInt(o.remainingToPay);

  const run = async (act: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await act();
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  const advance = () =>
    run(async () => {
      const p = paymentRow(method, amount, left);
      if (!p.ok) {
        setError(t(p.error));
        return;
      }
      const res = await api.recordOrderAdvance(o.id, {
        clientRequestId: generateBrowserUuidV7(),
        payments: [p.row],
      });
      setAmount('');
      props.onChanged(t('buyurtma.advanced', { sum: som(p.tiyin) }), res.order);
    });

  const ready = () =>
    run(async () => {
      const res = await api.markOrderReady(o.id, generateBrowserUuidV7());
      props.onChanged(t('buyurtma.readyDone', { code: o.orderCode }), res.order);
    });

  const deliver = () =>
    run(async () => {
      const payments: OrderPaymentRow[] = left > 0n ? [rowForTiyin(method, left)] : [];
      if (!window.confirm(t('buyurtma.deliverConfirm', { sum: som(left) }))) return;
      const res = await api.deliverOrder(o.id, {
        clientRequestId: generateBrowserUuidV7(),
        expectedTotal: o.totalAmount,
        payments,
      });
      props.onChanged(
        t('buyurtma.delivered', { code: o.orderCode, receipt: res.sale.receiptCode }),
        res.order,
      );
    });

  const cancel = () =>
    run(async () => {
      if (reason.trim() === '') {
        setError(t('buyurtma.err.reason'));
        return;
      }
      if (!window.confirm(t('buyurtma.cancelConfirm', { sum: som(o.netAdvance) }))) return;
      const res = await api.cancelOrder(o.id, {
        clientRequestId: generateBrowserUuidV7(),
        reason: reason.trim(),
      });
      props.onChanged(t('buyurtma.cancelled', { code: o.orderCode }), res.order);
    });

  return (
    <div data-testid="buyurtma-detail">
      <h3 className="pos-modal-title">
        {o.orderCode} · {o.customerName}
      </h3>
      {o.customerPhoneNormalized && <p className="pos-muted">{o.customerPhoneNormalized}</p>}
      {o.note && <p className="pos-muted">{o.note}</p>}
      <table className="pos-table">
        <tbody>
          {o.lines.map((l) => (
            <tr key={l.id}>
              <td>{l.itemName}</td>
              <td className="pos-num">
                {formatMilliToQtyString(l.qty)} {t(`unit.${l.unit}` as 'unit.dona')}
              </td>
              <td className="pos-num">{som(l.finalTotal)}</td>
            </tr>
          ))}
          <tr>
            <td colSpan={2}>{t('buyurtma.col.total')}</td>
            <td className="pos-num">
              <strong>{som(o.totalAmount)}</strong>
            </td>
          </tr>
          <tr>
            <td colSpan={2}>{t('buyurtma.advance')}</td>
            <td className="pos-num" data-testid="buyurtma-advance">
              {som(o.netAdvance)}
            </td>
          </tr>
          <tr>
            <td colSpan={2}>{t('buyurtma.col.left')}</td>
            <td className="pos-num" data-testid="buyurtma-left">
              <strong>{som(o.remainingToPay)}</strong>
            </td>
          </tr>
        </tbody>
      </table>

      {open && (
        <>
          <div className="pos-toolbar-row">
            <select
              className="pos-input"
              aria-label={t('kirim.field.method')}
              data-testid="buyurtma-method"
              value={method}
              onChange={(e) => setMethod(e.target.value as OrderPayMethod)}
            >
              {ORDER_PAY_METHODS.map((m) => (
                <option key={m} value={m}>
                  {t(`payment.method.${m}`)}
                </option>
              ))}
            </select>
            {left > 0n && (
              <>
                <input
                  className="pos-input"
                  inputMode="decimal"
                  placeholder={t('buyurtma.advanceAmount')}
                  data-testid="buyurtma-advance-amount"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                <button
                  type="button"
                  className="pos-btn"
                  disabled={busy}
                  data-testid="buyurtma-advance-btn"
                  onClick={() => void advance()}
                >
                  {t('buyurtma.takeAdvance')}
                </button>
              </>
            )}
          </div>
          <div className="pos-detail-actions">
            {o.status !== 'ready' && (
              <button
                type="button"
                className="pos-btn"
                disabled={busy}
                data-testid="buyurtma-ready-btn"
                onClick={() => void ready()}
              >
                {t('buyurtma.markReady')}
              </button>
            )}
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              disabled={busy}
              data-testid="buyurtma-deliver-btn"
              onClick={() => void deliver()}
            >
              {left > 0n ? t('buyurtma.deliverPay', { sum: som(left) }) : t('buyurtma.deliver')}
            </button>
          </div>
          <div className="pos-toolbar-row">
            <input
              className="pos-input"
              placeholder={t('buyurtma.cancelReason')}
              data-testid="buyurtma-cancel-reason"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <button
              type="button"
              className="pos-btn pos-btn-danger-soft"
              disabled={busy}
              data-testid="buyurtma-cancel-btn"
              onClick={() => void cancel()}
            >
              {t('buyurtma.cancel')}
            </button>
          </div>
        </>
      )}
      {o.status === 'cancelled' && o.cancelReason && (
        <p className="pos-muted">
          {t('buyurtma.cancelReason')}: {o.cancelReason}
        </p>
      )}
      {error && (
        <p className="pos-form-error" role="alert" data-testid="buyurtma-error">
          {error}
        </p>
      )}
    </div>
  );
}

function NewOrder(props: {
  readonly api: HubApiClient;
  readonly onCancel: () => void;
  readonly onCreated: (order: OrderDto) => void;
}) {
  const { api } = props;
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<readonly OrderRow[]>([]);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly ProductSummaryDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => generateBrowserUuidV7());

  useEffect(() => {
    if (query.trim().length < 2) {
      setFound([]);
      return;
    }
    const id = setTimeout(() => {
      void api
        .listProducts({ q: query.trim(), limit: 8 })
        .then((res) => setFound(res.products))
        .catch(() => setFound([]));
    }, 200);
    return () => clearTimeout(id);
  }, [api, query]);

  const submit = async () => {
    const r = orderRequest({ customerName, customerPhone, dueDate, note, rows });
    if (!r.ok) {
      setError(`${t(r.error)}${r.productName ? ` (${r.productName})` : ''}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.createOrder({ clientRequestId: requestId, ...r.body });
      props.onCreated(res.order);
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pos-card" data-testid="buyurtma-form">
      <div className="pos-toolbar-row">
        <Field id="bu-name" label={t('buyurtma.field.customer')}>
          <input
            id="bu-name"
            className="pos-input"
            data-testid="buyurtma-customer"
            value={customerName}
            onChange={(e) => setCustomerName(e.target.value)}
          />
        </Field>
        <Field id="bu-phone" label={t('kirim.col.phone')}>
          <input
            id="bu-phone"
            className="pos-input"
            inputMode="tel"
            placeholder="+998 90 123 45 67"
            value={customerPhone}
            onChange={(e) => setCustomerPhone(e.target.value)}
          />
        </Field>
        <Field id="bu-due" label={t('buyurtma.field.due')}>
          <input
            id="bu-due"
            type="date"
            className="pos-input"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </Field>
      </div>
      <Field id="bu-note" label={t('buyurtma.field.note')}>
        <input
          id="bu-note"
          className="pos-input"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      <input
        className="pos-input pos-input-search"
        placeholder={t('kirim.searchHint')}
        data-testid="buyurtma-product-search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="pos-toolbar-row">
        {found.map((p) => (
          <button
            key={p.id}
            type="button"
            className="pos-btn"
            data-testid={`buyurtma-pick-${p.name}`}
            onClick={() => {
              setRows((prev) =>
                prev.some((r) => r.productId === p.id)
                  ? prev
                  : [...prev, { productId: p.id, productName: p.name, unit: p.unit, qty: '1' }],
              );
              setQuery('');
              setFound([]);
            }}
          >
            + {p.name} · {som(p.salePrice)}
          </button>
        ))}
      </div>
      {rows.length > 0 && (
        <table className="pos-table" data-testid="buyurtma-lines">
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.productId}>
                <td>{r.productName}</td>
                <td>
                  <input
                    className="pos-input"
                    inputMode="decimal"
                    aria-label={t('kirim.col.qty')}
                    data-testid={`buyurtma-qty-${String(i)}`}
                    value={r.qty}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)),
                      )
                    }
                  />{' '}
                  {t(`unit.${r.unit}` as 'unit.dona')}
                </td>
                <td>
                  <button
                    type="button"
                    className="pos-btn pos-btn-ghost"
                    aria-label={t('kirim.removeLine')}
                    onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
                  >
                    <Icon name="trash" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error && (
        <p className="pos-form-error" role="alert" data-testid="buyurtma-form-error">
          {error}
        </p>
      )}
      <div className="pos-detail-actions">
        <button type="button" className="pos-btn" onClick={props.onCancel}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="pos-btn pos-btn-primary"
          disabled={busy}
          data-testid="buyurtma-submit"
          onClick={() => void submit()}
        >
          {t('buyurtma.submit')}
        </button>
      </div>
    </div>
  );
}
