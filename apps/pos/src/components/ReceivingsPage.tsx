import type {
  ProductSummaryDto,
  ReceivingDto,
  ReceivingListItemDto,
  SupplierSummaryDto,
} from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { formatMilliToQtyString, formatTiyinToSom, parseSomInputToTiyinString } from '@mezon/ui';
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { generateBrowserUuidV7 } from '../utils/browser-uuid.js';
import { describeHubError } from '../utils/error-text.js';
import { type ReceivingRow, planReceiving } from '../utils/receiving-plan.js';
import { planSupplierReturn } from '../utils/stock-out.js';
import { Icon } from './Icon.js';

type Tab = 'receivings' | 'suppliers';

function som(tiyin: string | bigint): string {
  return `${formatTiyinToSom(typeof tiyin === 'bigint' ? tiyin : BigInt(tiyin))} ${t('common.currency')}`;
}

function formatDate(ms: string | null): string {
  if (ms === null) return '—';
  const d = new Date(Number(ms));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * C33: goods receiving and suppliers. Goods that came from a supplier go into stock with
 * their cost (or "price not known yet"), the supplier's debt grows, and the debt is paid here.
 */
export function ReceivingsPage(props: {
  readonly api: HubApiClient;
  readonly onError: (err: unknown) => void;
}) {
  const { api, onError } = props;
  const [tab, setTab] = useState<Tab>('receivings');
  const [suppliers, setSuppliers] = useState<readonly SupplierSummaryDto[]>([]);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSuppliers = useCallback(async () => {
    try {
      setSuppliers((await api.listSuppliers()).items);
    } catch (err) {
      onError(err);
    }
  }, [api, onError]);

  useEffect(() => {
    void loadSuppliers();
  }, [loadSuppliers]);

  return (
    <section className="pos-page" data-testid="receivings-page">
      <header className="pos-page-header">
        <div>
          <h2 className="pos-page-title pos-title-icon">
            <Icon name="arrowIn" />
            {t('kirim.title')}
          </h2>
          <p className="pos-page-subtitle">{t('kirim.subtitle')}</p>
        </div>
        <div className="pos-toolbar-row">
          <div className="pos-segmented" role="tablist">
            {(['receivings', 'suppliers'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={tab === k ? 'pos-segmented-active' : ''}
                data-testid={`kirim-tab-${k}`}
                onClick={() => {
                  setCreating(false);
                  setTab(k);
                }}
              >
                {t(`kirim.tab.${k}`)}
              </button>
            ))}
          </div>
          {tab === 'receivings' && !creating && (
            <button
              type="button"
              className="pos-btn pos-btn-primary pos-title-icon"
              data-testid="kirim-new-btn"
              onClick={() => {
                setNotice(null);
                setCreating(true);
              }}
            >
              <Icon name="plus" />
              {t('kirim.new')}
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div className="pos-success-banner" role="status" data-testid="kirim-notice">
          {notice}
        </div>
      )}

      {tab === 'receivings' && creating && (
        <NewReceiving
          api={api}
          suppliers={suppliers}
          onSupplierAdded={() => void loadSuppliers()}
          onCancel={() => setCreating(false)}
          onPosted={(r) => {
            setCreating(false);
            setNotice(t('kirim.posted', { code: r.receivingCode, total: som(r.knownCostTotal) }));
            void loadSuppliers();
          }}
        />
      )}
      {tab === 'receivings' && !creating && (
        <ReceivingList
          api={api}
          suppliers={suppliers}
          onError={onError}
          onReturned={(message) => {
            setNotice(message);
            void loadSuppliers();
          }}
        />
      )}
      {tab === 'suppliers' && (
        <SupplierList
          api={api}
          suppliers={suppliers}
          onChanged={(msg) => {
            setNotice(msg);
            void loadSuppliers();
          }}
        />
      )}
    </section>
  );
}

function ReceivingList(props: {
  readonly api: HubApiClient;
  readonly suppliers: readonly SupplierSummaryDto[];
  readonly onError: (err: unknown) => void;
  readonly onReturned: (message: string) => void;
}) {
  const { api, suppliers, onError, onReturned } = props;
  const [returning, setReturning] = useState(false);
  const [items, setItems] = useState<readonly ReceivingListItemDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [detail, setDetail] = useState<ReceivingDto | null>(null);
  const names = useMemo(() => new Map(suppliers.map((s) => [s.id, s.name])), [suppliers]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.listReceivings();
        setItems(res.items.filter((i) => i.status === 'posted'));
      } catch (err) {
        onError(err);
      } finally {
        setLoaded(true);
      }
    })();
  }, [api, onError]);

  const open = async (id: string) => {
    setReturning(false);
    try {
      setDetail(await api.getReceiving(id));
    } catch (err) {
      onError(err);
    }
  };

  return (
    <div className="pos-split">
      <div className="pos-card pos-card-flush">
        {loaded && items.length === 0 ? (
          <p className="pos-empty" data-testid="kirim-empty">
            {t('kirim.empty')}
          </p>
        ) : (
          <table className="pos-table" data-testid="kirim-table">
            <thead>
              <tr>
                <th>{t('kirim.col.no')}</th>
                <th>{t('kirim.col.date')}</th>
                <th>{t('kirim.col.supplier')}</th>
                <th className="pos-num">{t('kirim.col.lines')}</th>
                <th className="pos-num">{t('kirim.col.total')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr
                  key={r.id}
                  className={`pos-row-click ${detail?.id === r.id ? 'pos-cart-row-selected' : ''}`}
                  data-testid={`kirim-row-${r.receivingCode ?? r.id}`}
                  onClick={() => void open(r.id)}
                >
                  <td>
                    <strong>{r.receivingCode ?? '—'}</strong>
                    {r.supplierInvoiceNo && (
                      <div className="pos-muted pos-small">
                        {t('kirim.invoice')}: {r.supplierInvoiceNo}
                      </div>
                    )}
                  </td>
                  <td className="pos-muted">{formatDate(r.postedAtMs ?? r.createdAtMs)}</td>
                  <td>{names.get(r.supplierId) ?? '—'}</td>
                  <td className="pos-num">{r.lineCount}</td>
                  <td className="pos-num">
                    <strong>{som(r.knownCostTotal)}</strong>
                    {r.unknownCostLineCount > 0 && (
                      <div>
                        <span className="pos-badge pos-badge-warning">
                          {t('kirim.unknownCount', { n: r.unknownCostLineCount })}
                        </span>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="pos-card">
        {detail === null ? (
          <p className="pos-empty">{t('kirim.pick')}</p>
        ) : (
          <div data-testid="kirim-detail">
            <h3 className="pos-modal-title">
              {detail.receivingCode} · {names.get(detail.supplierId) ?? ''}
            </h3>
            <table className="pos-table">
              <tbody>
                {detail.lines.map((l) => (
                  <tr key={l.id}>
                    <td>{l.productName}</td>
                    <td className="pos-num">
                      {formatMilliToQtyString(l.qty)} {t(`unit.${l.unit}` as 'unit.dona')}
                    </td>
                    <td className="pos-num">
                      {l.costStatus === 'unknown' ? (
                        <span className="pos-badge pos-badge-warning">
                          {t('kirim.costUnknown')}
                        </span>
                      ) : (
                        som(l.effectiveTotalCost)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>
              <strong>
                {t('kirim.col.total')}: {som(detail.knownCostTotal)}
              </strong>
            </p>
            {returning ? (
              <SupplierReturnForm
                api={api}
                receiving={detail}
                onCancel={() => setReturning(false)}
                onDone={(message) => {
                  setReturning(false);
                  onReturned(message);
                  void open(detail.id);
                }}
              />
            ) : (
              detail.lines.some((l) => BigInt(l.qty) > BigInt(l.returnedQty)) && (
                <button
                  type="button"
                  className="pos-btn"
                  data-testid="kirim-return-btn"
                  onClick={() => setReturning(true)}
                >
                  {t('qaytarish.open')}
                </button>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const emptyRow = (p: ProductSummaryDto): ReceivingRow => ({
  productId: p.id,
  productName: p.name,
  unit: p.unit,
  qty: '1',
  cost: '',
  costMode: 'unit',
  costUnknown: false,
  expiry: '',
});

function NewReceiving(props: {
  readonly api: HubApiClient;
  readonly suppliers: readonly SupplierSummaryDto[];
  readonly onSupplierAdded: () => void;
  readonly onCancel: () => void;
  readonly onPosted: (r: ReceivingDto) => void;
}) {
  const { api, suppliers } = props;
  const active = suppliers.filter((s) => s.isActive);
  const [supplierId, setSupplierId] = useState<string>('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [rows, setRows] = useState<readonly ReceivingRow[]>([]);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly ProductSummaryDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [addingSupplier, setAddingSupplier] = useState(false);
  // One request id per attempt: a retry after a network drop does not receive twice.
  const [requestId] = useState(() => generateBrowserUuidV7());

  useEffect(() => {
    if (supplierId === '' && active[0]) setSupplierId(active[0].id);
  }, [active, supplierId]);

  useEffect(() => {
    if (query.trim().length < 2) {
      setFound([]);
      return;
    }
    const id = setTimeout(() => {
      void api
        .listProducts({ q: query.trim(), limit: 8 })
        .then((res) => setFound(res.products.filter((p) => !p.unlimited)))
        .catch(() => setFound([]));
    }, 200);
    return () => clearTimeout(id);
  }, [api, query]);

  const setRow = (i: number, patch: Partial<ReceivingRow>) =>
    setRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const plan = planReceiving(rows);
  const total = plan.ok ? plan.knownTotal : null;

  const submit = async () => {
    setError(null);
    if (supplierId === '') {
      setError(t('kirim.err.supplier'));
      return;
    }
    if (rows.length === 0) {
      setError(t('kirim.err.empty'));
      return;
    }
    if (!plan.ok) {
      setError(`${t(plan.error)} (${rows[plan.row]?.productName ?? ''})`);
      return;
    }
    setBusy(true);
    try {
      const draft = await api.createReceivingDraft({
        supplierId,
        supplierInvoiceNo: invoiceNo.trim() === '' ? undefined : invoiceNo.trim(),
        lines: plan.lines.map((l) => l.line),
      });
      const res = await api.postReceivingDraft(draft.draft.id, requestId);
      props.onPosted(res.receiving);
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pos-card" data-testid="kirim-new">
      <div className="pos-toolbar-row">
        <Field id="kirim-supplier" label={t('kirim.field.supplier')}>
          <div className="pos-toolbar-row">
            <select
              id="kirim-supplier"
              className="pos-input"
              data-testid="kirim-supplier-select"
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
            >
              {active.length === 0 && <option value="">{t('kirim.noSuppliers')}</option>}
              {active.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="pos-btn"
              data-testid="kirim-add-supplier-btn"
              onClick={() => setAddingSupplier(true)}
            >
              {t('kirim.addSupplier')}
            </button>
          </div>
        </Field>
        <Field id="kirim-invoice" label={t('kirim.field.invoice')}>
          <input
            id="kirim-invoice"
            className="pos-input"
            data-testid="kirim-invoice-input"
            value={invoiceNo}
            onChange={(e) => setInvoiceNo(e.target.value)}
          />
        </Field>
      </div>

      <Field id="kirim-search" label={t('kirim.field.product')}>
        <input
          id="kirim-search"
          className="pos-input pos-input-search"
          data-testid="kirim-product-search"
          placeholder={t('kirim.searchHint')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </Field>
      {found.length > 0 && (
        <div className="pos-toolbar-row" data-testid="kirim-found">
          {found.map((p) => (
            <button
              key={p.id}
              type="button"
              className="pos-btn"
              data-testid={`kirim-pick-${p.id}`}
              onClick={() => {
                setRows((prev) =>
                  prev.some((r) => r.productId === p.id) ? prev : [...prev, emptyRow(p)],
                );
                setQuery('');
                setFound([]);
              }}
            >
              + {p.name}
            </button>
          ))}
        </div>
      )}

      {rows.length > 0 && (
        <table className="pos-table" data-testid="kirim-lines">
          <thead>
            <tr>
              <th>{t('kirim.col.product')}</th>
              <th>{t('kirim.col.qty')}</th>
              <th>{t('kirim.col.cost')}</th>
              <th>{t('kirim.col.expiry')}</th>
              <th className="pos-num">{t('kirim.col.total')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              let lineTotal: string = '—';
              if (!r.costUnknown) {
                try {
                  const planned = planReceiving([r]);
                  if (planned.ok && planned.lines[0]) lineTotal = som(planned.lines[0].totalTiyin);
                } catch {
                  lineTotal = '—';
                }
              }
              return (
                <tr key={r.productId} data-testid={`kirim-line-${String(i)}`}>
                  <td>
                    <strong>{r.productName}</strong>
                  </td>
                  <td>
                    <input
                      className="pos-input"
                      inputMode="decimal"
                      aria-label={t('kirim.col.qty')}
                      data-testid={`kirim-qty-${String(i)}`}
                      value={r.qty}
                      onChange={(e) => setRow(i, { qty: e.target.value })}
                    />{' '}
                    {t(`unit.${r.unit}` as 'unit.dona')}
                  </td>
                  <td>
                    <input
                      className="pos-input"
                      inputMode="decimal"
                      aria-label={t('kirim.col.cost')}
                      data-testid={`kirim-cost-${String(i)}`}
                      disabled={r.costUnknown}
                      value={r.cost}
                      onChange={(e) => setRow(i, { cost: e.target.value })}
                    />
                    <select
                      className="pos-input"
                      aria-label={t('kirim.costMode')}
                      data-testid={`kirim-mode-${String(i)}`}
                      disabled={r.costUnknown}
                      value={r.costMode}
                      onChange={(e) => setRow(i, { costMode: e.target.value as 'unit' | 'total' })}
                    >
                      <option value="unit">{t('kirim.mode.unit')}</option>
                      <option value="total">{t('kirim.mode.total')}</option>
                    </select>
                    <label className="pos-small">
                      <input
                        type="checkbox"
                        data-testid={`kirim-unknown-${String(i)}`}
                        checked={r.costUnknown}
                        onChange={(e) => setRow(i, { costUnknown: e.target.checked })}
                      />{' '}
                      {t('kirim.costUnknown')}
                    </label>
                  </td>
                  <td>
                    <input
                      className="pos-input"
                      type="date"
                      aria-label={t('kirim.col.expiry')}
                      data-testid={`kirim-expiry-${String(i)}`}
                      value={r.expiry}
                      onChange={(e) => setRow(i, { expiry: e.target.value })}
                    />
                  </td>
                  <td className="pos-num">{lineTotal}</td>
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
              );
            })}
          </tbody>
        </table>
      )}

      {error && (
        <p className="pos-form-error" role="alert" data-testid="kirim-error">
          {error}
        </p>
      )}
      <div className="pos-detail-actions">
        <strong data-testid="kirim-total">
          {t('kirim.col.total')}: {total === null ? '—' : som(total)}
        </strong>
        <button type="button" className="pos-btn" onClick={props.onCancel}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="pos-btn pos-btn-primary"
          disabled={busy}
          data-testid="kirim-submit"
          onClick={() => void submit()}
        >
          {t('kirim.submit')}
        </button>
      </div>

      {addingSupplier && (
        <SupplierDialog
          api={api}
          onClose={() => setAddingSupplier(false)}
          onDone={(s) => {
            setAddingSupplier(false);
            setSupplierId(s.id);
            props.onSupplierAdded();
          }}
        />
      )}
    </div>
  );
}

function SupplierList(props: {
  readonly api: HubApiClient;
  readonly suppliers: readonly SupplierSummaryDto[];
  readonly onChanged: (message: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState<SupplierSummaryDto | null>(null);
  return (
    <>
      <div className="pos-toolbar-row">
        <button
          type="button"
          className="pos-btn pos-btn-primary pos-title-icon"
          data-testid="supplier-add-btn"
          onClick={() => setAdding(true)}
        >
          <Icon name="plus" />
          {t('kirim.addSupplier')}
        </button>
      </div>
      <div className="pos-card pos-card-flush">
        {props.suppliers.length === 0 ? (
          <p className="pos-empty">{t('kirim.noSuppliers')}</p>
        ) : (
          <table className="pos-table" data-testid="supplier-table">
            <thead>
              <tr>
                <th>{t('kirim.col.supplier')}</th>
                <th>{t('kirim.col.phone')}</th>
                <th className="pos-num">{t('kirim.col.debt')}</th>
                <th className="pos-num">{t('kirim.col.overdue')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {props.suppliers.map((s) => (
                <tr key={s.id} data-testid={`supplier-row-${s.name}`}>
                  <td>
                    <strong>{s.name}</strong>
                    {s.contactPerson && (
                      <div className="pos-muted pos-small">{s.contactPerson}</div>
                    )}
                  </td>
                  <td className="pos-muted">{s.phoneNormalized ?? '—'}</td>
                  <td className="pos-num">
                    <strong>{som(s.debtBalance)}</strong>
                    {BigInt(s.advanceBalance) > 0n && (
                      <div className="pos-muted pos-small">
                        {t('kirim.advance')}: {som(s.advanceBalance)}
                      </div>
                    )}
                  </td>
                  <td className="pos-num">
                    {BigInt(s.overdueAmount) > 0n ? (
                      <span className="pos-badge pos-badge-danger">{som(s.overdueAmount)}</span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="pos-num">
                    {BigInt(s.debtBalance) > 0n && (
                      <button
                        type="button"
                        className="pos-btn"
                        data-testid={`supplier-pay-${s.name}`}
                        onClick={() => setPaying(s)}
                      >
                        {t('kirim.pay')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {adding && (
        <SupplierDialog
          api={props.api}
          onClose={() => setAdding(false)}
          onDone={(s) => {
            setAdding(false);
            props.onChanged(t('kirim.supplierAdded', { name: s.name }));
          }}
        />
      )}
      {paying && (
        <PayDialog
          api={props.api}
          supplier={paying}
          onClose={() => setPaying(null)}
          onDone={(amount) => {
            const name = paying.name;
            setPaying(null);
            props.onChanged(t('kirim.paid', { name, amount: som(amount) }));
          }}
        />
      )}
    </>
  );
}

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

function Dialog(props: {
  readonly title: string;
  readonly testId: string;
  readonly error: string | null;
  readonly busy: boolean;
  readonly submitLabel: string;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
  readonly children: ReactNode;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    props.onSubmit();
  };
  return (
    <div className="pos-modal-backdrop" data-testid={props.testId}>
      <form className="pos-modal-card" onSubmit={submit}>
        <div className="pos-modal-header">
          <h3 className="pos-modal-title">{props.title}</h3>
        </div>
        {props.children}
        {props.error && (
          <p className="pos-form-error" role="alert" data-testid="kirim-dialog-error">
            {props.error}
          </p>
        )}
        <div className="pos-detail-actions">
          <button type="button" className="pos-btn" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            className="pos-btn pos-btn-primary"
            disabled={props.busy}
            data-testid="kirim-dialog-submit"
          >
            {props.submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

function SupplierDialog(props: {
  readonly api: HubApiClient;
  readonly onClose: () => void;
  readonly onDone: (s: SupplierSummaryDto) => void;
}) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [contact, setContact] = useState('');
  const [dueDays, setDueDays] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (name.trim() === '') {
      setError(t('kirim.err.supplierName'));
      return;
    }
    const days = dueDays.trim() === '' ? undefined : Number(dueDays.trim());
    if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 365)) {
      setError(t('kirim.err.dueDays'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await props.api.createSupplier({
        name: name.trim(),
        phone: phone.trim() === '' ? undefined : phone.trim(),
        contactPerson: contact.trim() === '' ? undefined : contact.trim(),
        defaultDueDays: days,
      });
      props.onDone(res.supplier);
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('kirim.addSupplier')}
      testId="supplier-modal"
      error={error}
      busy={busy}
      submitLabel={t('common.save')}
      onClose={props.onClose}
      onSubmit={() => void submit()}
    >
      <Field id="sup-name" label={t('kirim.field.supplierName')}>
        <input
          id="sup-name"
          className="pos-input"
          autoFocus
          data-testid="supplier-name-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field id="sup-phone" label={t('kirim.col.phone')}>
        <input
          id="sup-phone"
          className="pos-input"
          inputMode="tel"
          placeholder="+998 90 123 45 67"
          data-testid="supplier-phone-input"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </Field>
      <Field id="sup-contact" label={t('kirim.field.contact')}>
        <input
          id="sup-contact"
          className="pos-input"
          value={contact}
          onChange={(e) => setContact(e.target.value)}
        />
      </Field>
      <Field id="sup-due" label={t('kirim.field.dueDays')}>
        <input
          id="sup-due"
          className="pos-input"
          inputMode="numeric"
          value={dueDays}
          onChange={(e) => setDueDays(e.target.value.replace(/\D/g, '').slice(0, 3))}
        />
      </Field>
    </Dialog>
  );
}

function PayDialog(props: {
  readonly api: HubApiClient;
  readonly supplier: SupplierSummaryDto;
  readonly onClose: () => void;
  readonly onDone: (amountTiyin: bigint) => void;
}) {
  const [amount, setAmount] = useState(formatTiyinToSom(BigInt(props.supplier.debtBalance)));
  const [method, setMethod] = useState<'cash' | 'card' | 'other'>('cash');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => generateBrowserUuidV7());

  const submit = async () => {
    let tiyin: bigint;
    try {
      tiyin = BigInt(parseSomInputToTiyinString(amount));
    } catch {
      setError(t('kirim.err.amount'));
      return;
    }
    if (tiyin <= 0n) {
      setError(t('kirim.err.amount'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.api.paySupplier(props.supplier.id, {
        clientRequestId: requestId,
        method,
        amount: tiyin.toString(),
        reason: note.trim() === '' ? null : note.trim(),
      });
      props.onDone(tiyin);
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('kirim.payTitle', { name: props.supplier.name })}
      testId="supplier-pay-modal"
      error={error}
      busy={busy}
      submitLabel={t('kirim.pay')}
      onClose={props.onClose}
      onSubmit={() => void submit()}
    >
      <p className="pos-muted">
        {t('kirim.col.debt')}: <strong>{som(props.supplier.debtBalance)}</strong>
      </p>
      <Field id="pay-amount" label={t('kirim.field.amount')}>
        <input
          id="pay-amount"
          className="pos-input"
          inputMode="decimal"
          data-testid="supplier-pay-amount"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>
      <Field id="pay-method" label={t('kirim.field.method')}>
        <select
          id="pay-method"
          className="pos-input"
          data-testid="supplier-pay-method"
          value={method}
          onChange={(e) => setMethod(e.target.value as 'cash' | 'card' | 'other')}
        >
          <option value="cash">{t('kirim.method.cash')}</option>
          <option value="card">{t('kirim.method.card')}</option>
          <option value="other">{t('kirim.method.other')}</option>
        </select>
      </Field>
      <Field id="pay-note" label={t('kirim.field.note')}>
        <input
          id="pay-note"
          className="pos-input"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </Dialog>
  );
}

function SupplierReturnForm(props: {
  readonly api: HubApiClient;
  readonly receiving: ReceivingDto;
  readonly onCancel: () => void;
  readonly onDone: (message: string) => void;
}) {
  const { api, receiving } = props;
  const [inputs, setInputs] = useState<Readonly<Record<string, string>>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => generateBrowserUuidV7());

  const submit = async () => {
    const plan = planSupplierReturn(
      receiving.lines.map((l) => ({
        receivingLineId: l.id,
        productName: l.productName,
        unit: l.unit,
        qty: BigInt(l.qty),
        returnedQty: BigInt(l.returnedQty),
        input: inputs[l.id] ?? '',
      })),
    );
    if (!plan.ok) {
      setError(`${t(plan.error)}${plan.productName ? ` (${plan.productName})` : ''}`);
      return;
    }
    if (reason.trim() === '') {
      setError(t('qaytarish.err.reason'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.createSupplierReturn(receiving.id, {
        clientRequestId: requestId,
        reason: reason.trim(),
        items: plan.items.map((i) => ({ receivingLineId: i.receivingLineId, qty: i.qty })),
      });
      props.onDone(
        t('qaytarish.done', {
          code: res.supplierReturn.returnCode,
          total: som(res.supplierReturn.totalReturnCost),
        }),
      );
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="kirim-return-form">
      <h4>{t('qaytarish.title')}</h4>
      <table className="pos-table">
        <tbody>
          {receiving.lines.map((l) => {
            const left = BigInt(l.qty) - BigInt(l.returnedQty);
            return (
              <tr key={l.id}>
                <td>{l.productName}</td>
                <td className="pos-muted pos-small">
                  {t('qaytarish.left')}: {formatMilliToQtyString(left)}
                </td>
                <td>
                  <input
                    className="pos-input"
                    inputMode="decimal"
                    aria-label={t('kirim.col.qty')}
                    data-testid={`kirim-return-qty-${l.productName}`}
                    disabled={left <= 0n}
                    value={inputs[l.id] ?? ''}
                    onChange={(e) => setInputs((prev) => ({ ...prev, [l.id]: e.target.value }))}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <input
        className="pos-input"
        placeholder={t('qaytarish.reason')}
        data-testid="kirim-return-reason"
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {error && (
        <p className="pos-form-error" role="alert" data-testid="kirim-return-error">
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
          data-testid="kirim-return-submit"
          onClick={() => void submit()}
        >
          {t('qaytarish.submit')}
        </button>
      </div>
    </div>
  );
}
