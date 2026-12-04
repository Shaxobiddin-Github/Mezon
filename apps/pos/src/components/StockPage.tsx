import type { BatchSummaryDto, CashierStockBalanceDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { formatMilliToQtyString, formatTiyinToSom } from '@mezon/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { describeHubError } from '../utils/error-text.js';
import { type CountRow, countDiffMilli, planInventoryCount } from '../utils/inventory-plan.js';
import { batchState } from '../utils/batch-state.js';
import { WRITE_OFF_REASONS, type WriteOffReason, planWriteOff } from '../utils/stock-out.js';
import { Icon } from './Icon.js';

type Tab = 'balances' | 'batches' | 'count' | 'writeoff';

const OPEN_COUNT_KEY = 'mezon.pos.openInventoryCount';
const PATCH_CHUNK = 500;

function readOpenCount(): string | null {
  try {
    return window.localStorage.getItem(OPEN_COUNT_KEY);
  } catch {
    return null;
  }
}

function writeOpenCount(id: string | null): void {
  try {
    if (id === null) window.localStorage.removeItem(OPEN_COUNT_KEY);
    else window.localStorage.setItem(OPEN_COUNT_KEY, id);
  } catch {
    // Private mode / blocked storage: the count still works in this sitting.
  }
}

function qty(milli: string | bigint | null, unit: string): string {
  if (milli === null) return '—';
  return `${formatMilliToQtyString(milli)} ${t(`unit.${unit}` as 'unit.dona')}`;
}

function som(tiyin: string | bigint): string {
  return `${formatTiyinToSom(typeof tiyin === 'bigint' ? tiyin : BigInt(tiyin))} ${t('common.currency')}`;
}

/**
 * C34: what is on the shelf (qty, low stock, value at cost) and a stock count: the person
 * types what they counted, the kassa writes off shortages and adds surpluses.
 */
export function StockPage(props: {
  readonly api: HubApiClient;
  readonly onError: (err: unknown) => void;
}) {
  const { api, onError } = props;
  const [tab, setTab] = useState<Tab>(() => (readOpenCount() ? 'count' : 'balances'));
  const [balances, setBalances] = useState<readonly CashierStockBalanceDto[]>([]);
  const [values, setValues] = useState<ReadonlyMap<string, string>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.listStockBalances();
      setBalances(res.balances.filter((b) => !b.unlimited && b.variantId === null));
      try {
        const val = await api.listStockValuation();
        setValues(
          new Map(
            val.valuations
              .filter((v) => v.variantId === null)
              .map((v) => [v.productId, v.totalValue]),
          ),
        );
      } catch {
        setValues(new Map());
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoaded(true);
    }
  }, [api, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="pos-page" data-testid="stock-page">
      <header className="pos-page-header">
        <div>
          <h2 className="pos-page-title pos-title-icon">
            <Icon name="stack" />
            {t('ombor.title')}
          </h2>
          <p className="pos-page-subtitle">{t('ombor.subtitle')}</p>
        </div>
        <div className="pos-toolbar-row">
          <div className="pos-segmented" role="tablist">
            {(['balances', 'batches', 'count', 'writeoff'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={tab === k ? 'pos-segmented-active' : ''}
                data-testid={`ombor-tab-${k}`}
                onClick={() => setTab(k)}
              >
                {t(`ombor.tab.${k}`)}
              </button>
            ))}
          </div>
        </div>
      </header>

      {notice && (
        <div className="pos-success-banner" role="status" data-testid="ombor-notice">
          {notice}
        </div>
      )}

      {tab === 'balances' && <Balances balances={balances} values={values} loaded={loaded} />}
      {tab === 'batches' && <Batches api={api} balances={balances} onError={onError} />}
      {tab === 'writeoff' && (
        <WriteOff
          api={api}
          balances={balances}
          onDone={(message) => {
            setNotice(message);
            void load();
          }}
        />
      )}
      {tab === 'count' && (
        <InventoryCount
          api={api}
          balances={balances}
          onDone={(message) => {
            setNotice(message);
            setTab('balances');
            void load();
          }}
          onError={onError}
        />
      )}
    </section>
  );
}

function Balances(props: {
  readonly balances: readonly CashierStockBalanceDto[];
  readonly values: ReadonlyMap<string, string>;
  readonly loaded: boolean;
}) {
  const [query, setQuery] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return props.balances.filter(
      (b) => (!lowOnly || b.isLowStock) && (q === '' || b.productName.toLowerCase().includes(q)),
    );
  }, [props.balances, query, lowOnly]);
  const totalValue = useMemo(
    () => [...props.values.values()].reduce((sum, v) => sum + BigInt(v), 0n),
    [props.values],
  );
  const lowCount = props.balances.filter((b) => b.isLowStock).length;

  return (
    <>
      <div className="pos-toolbar-row">
        <input
          className="pos-input pos-input-search"
          data-testid="ombor-search"
          placeholder={t('ombor.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <label className="pos-small">
          <input
            type="checkbox"
            data-testid="ombor-low-only"
            checked={lowOnly}
            onChange={(e) => setLowOnly(e.target.checked)}
          />{' '}
          {t('ombor.lowOnly', { n: lowCount })}
        </label>
        {props.values.size > 0 && (
          <strong data-testid="ombor-total-value">
            {t('ombor.totalValue')}: {som(totalValue)}
          </strong>
        )}
      </div>
      <div className="pos-card pos-card-flush">
        {props.loaded && shown.length === 0 ? (
          <p className="pos-empty">{t('ombor.empty')}</p>
        ) : (
          <table className="pos-table" data-testid="ombor-table">
            <thead>
              <tr>
                <th>{t('ombor.col.product')}</th>
                <th className="pos-num">{t('ombor.col.qty')}</th>
                <th className="pos-num">{t('ombor.col.min')}</th>
                <th className="pos-num">{t('ombor.col.value')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => {
                const value = props.values.get(b.productId);
                return (
                  <tr key={b.productId} data-testid={`ombor-row-${b.productName}`}>
                    <td>
                      <strong>{b.productName}</strong>{' '}
                      {b.isLowStock && (
                        <span className="pos-badge pos-badge-warning">{t('ombor.low')}</span>
                      )}
                    </td>
                    <td className="pos-num">
                      <strong>{qty(b.qtyOnHand, b.unit)}</strong>
                    </td>
                    <td className="pos-num pos-muted">{qty(b.minStock, b.unit)}</td>
                    <td className="pos-num pos-muted">{value === undefined ? '—' : som(value)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

function InventoryCount(props: {
  readonly api: HubApiClient;
  readonly balances: readonly CashierStockBalanceDto[];
  readonly onDone: (message: string) => void;
  readonly onError: (err: unknown) => void;
}) {
  const { api, balances, onDone, onError } = props;
  const [countId, setCountId] = useState<string | null>(() => readOpenCount());
  const [productIds, setProductIds] = useState<readonly string[]>([]);
  const [counted, setCounted] = useState<Readonly<Record<string, string>>>({});
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byId = useMemo(
    () => new Map<string, CashierStockBalanceDto>(balances.map((b) => [b.productId, b])),
    [balances],
  );

  // Re-open a count left open (e.g. the kassa was closed in the middle of counting).
  useEffect(() => {
    if (countId === null) return;
    void (async () => {
      try {
        const res = await api.getInventoryCount(countId);
        if (res.count.status !== 'open') {
          writeOpenCount(null);
          setCountId(null);
          return;
        }
        setProductIds(res.lines.filter((l) => l.variantId === null).map((l) => l.productId));
        const typed: Record<string, string> = {};
        for (const l of res.lines) {
          if (l.countedQty !== null) typed[l.productId] = formatMilliToQtyString(l.countedQty);
        }
        setCounted((prev) => ({ ...typed, ...prev }));
      } catch {
        writeOpenCount(null);
        setCountId(null);
      }
    })();
  }, [api, countId]);

  const rows: readonly CountRow[] = useMemo(
    () =>
      productIds.flatMap((id) => {
        const b = byId.get(id);
        if (!b) return [];
        return [
          {
            productId: id,
            productName: b.productName,
            unit: b.unit,
            expectedMilli: b.qtyOnHand === null ? null : BigInt(b.qtyOnHand),
            counted: counted[id] ?? '',
          },
        ];
      }),
    [productIds, byId, counted],
  );
  const plan = planInventoryCount(rows);
  const q = query.trim().toLowerCase();
  const shown = q === '' ? rows : rows.filter((r) => r.productName.toLowerCase().includes(q));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.startInventoryCount({});
      writeOpenCount(res.count.id);
      setCounted({});
      setProductIds(res.lines.filter((l) => l.variantId === null).map((l) => l.productId));
      setCountId(res.count.id);
    } catch (err) {
      onError(err);
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (countId === null) return;
    if (!plan.ok) {
      setError(t('ombor.err.qty', { name: plan.productName }));
      return;
    }
    if (plan.countedRows === 0) {
      setError(t('ombor.err.nothing'));
      return;
    }
    if (
      !window.confirm(
        t('ombor.finishConfirm', {
          n: plan.countedRows,
          minus: plan.shortages,
          plus: plan.surpluses,
        }),
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      for (let i = 0; i < plan.lines.length; i += PATCH_CHUNK) {
        await api.recordInventoryCountLines(countId, {
          lines: plan.lines.slice(i, i + PATCH_CHUNK),
        });
      }
      const res = await api.finalizeInventoryCount(countId);
      writeOpenCount(null);
      setCountId(null);
      onDone(
        t('ombor.finished', {
          n: plan.countedRows,
          moves: res.adjustmentMoves.length,
        }),
      );
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (countId === null || !window.confirm(t('ombor.cancelConfirm'))) return;
    try {
      await api.cancelInventoryCount(countId);
    } catch (err) {
      onError(err);
    }
    writeOpenCount(null);
    setCountId(null);
    setProductIds([]);
    setCounted({});
  };

  if (countId === null) {
    return (
      <div className="pos-card" data-testid="ombor-count-start">
        <p>{t('ombor.countIntro')}</p>
        <button
          type="button"
          className="pos-btn pos-btn-primary"
          disabled={busy}
          data-testid="ombor-count-start-btn"
          onClick={() => void start()}
        >
          {t('ombor.countStart')}
        </button>
      </div>
    );
  }

  return (
    <div className="pos-card" data-testid="ombor-count">
      <div className="pos-toolbar-row">
        <input
          className="pos-input pos-input-search"
          data-testid="ombor-count-search"
          placeholder={t('ombor.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="pos-muted" data-testid="ombor-count-progress">
          {t('ombor.progress', { done: plan.ok ? plan.countedRows : 0, all: rows.length })}
        </span>
      </div>
      <table className="pos-table" data-testid="ombor-count-table">
        <thead>
          <tr>
            <th>{t('ombor.col.product')}</th>
            <th className="pos-num">{t('ombor.col.expected')}</th>
            <th>{t('ombor.col.counted')}</th>
            <th className="pos-num">{t('ombor.col.diff')}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => {
            const diff = countDiffMilli(r);
            return (
              <tr key={r.productId} data-testid={`ombor-count-row-${r.productName}`}>
                <td>{r.productName}</td>
                <td className="pos-num pos-muted">
                  {qty(r.expectedMilli === null ? null : r.expectedMilli, r.unit)}
                </td>
                <td>
                  <input
                    className="pos-input"
                    inputMode="decimal"
                    aria-label={t('ombor.col.counted')}
                    data-testid={`ombor-count-input-${r.productName}`}
                    value={r.counted}
                    onChange={(e) =>
                      setCounted((prev) => ({ ...prev, [r.productId]: e.target.value }))
                    }
                  />
                </td>
                <td className="pos-num">
                  {diff === null || diff === 0n ? (
                    <span className="pos-muted">{diff === 0n ? '✓' : ''}</span>
                  ) : (
                    <span className={`pos-badge pos-badge-${diff < 0n ? 'danger' : 'success'}`}>
                      {diff > 0n ? '+' : '−'}
                      {formatMilliToQtyString(diff < 0n ? -diff : diff)}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error && (
        <p className="pos-form-error" role="alert" data-testid="ombor-error">
          {error}
        </p>
      )}
      <div className="pos-detail-actions">
        <button type="button" className="pos-btn" onClick={() => void cancel()}>
          {t('ombor.countCancel')}
        </button>
        <button
          type="button"
          className="pos-btn pos-btn-primary"
          disabled={busy}
          data-testid="ombor-count-finish-btn"
          onClick={() => void finish()}
        >
          {t('ombor.countFinish')}
        </button>
      </div>
    </div>
  );
}

function WriteOff(props: {
  readonly api: HubApiClient;
  readonly balances: readonly CashierStockBalanceDto[];
  readonly onDone: (message: string) => void;
}) {
  const { api, balances, onDone } = props;
  const [query, setQuery] = useState('');
  const [productId, setProductId] = useState<string | null>(null);
  const [qtyInput, setQtyInput] = useState('1');
  const [reason, setReason] = useState<WriteOffReason>('damaged');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const product = balances.find((b) => b.productId === productId) ?? null;
  const q = query.trim().toLowerCase();
  const found =
    q.length < 2 ? [] : balances.filter((b) => b.productName.toLowerCase().includes(q)).slice(0, 8);

  const submit = async () => {
    if (product === null) {
      setError(t('chiqarish.err.product'));
      return;
    }
    const plan = planWriteOff({
      qty: qtyInput,
      unit: product.unit,
      onHandMilli: product.qtyOnHand === null ? null : BigInt(product.qtyOnHand),
    });
    if (!plan.ok) {
      setError(t(plan.error));
      return;
    }
    if (
      !window.confirm(
        t('chiqarish.confirm', {
          qty: qty(plan.qtyMilli, product.unit),
          name: product.productName,
        }),
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.writeOffStock({
        productId: product.productId,
        reason,
        qty: plan.qtyMilli.toString(),
        policy: 'block',
        note: note.trim() === '' ? null : note.trim(),
      });
      onDone(
        t('chiqarish.done', { qty: qty(plan.qtyMilli, product.unit), name: product.productName }),
      );
      setProductId(null);
      setQtyInput('1');
      setNote('');
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pos-card" data-testid="writeoff-panel">
      <p className="pos-muted">{t('chiqarish.intro')}</p>
      {product === null ? (
        <>
          <input
            className="pos-input pos-input-search"
            data-testid="writeoff-search"
            placeholder={t('ombor.search')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="pos-toolbar-row">
            {found.map((b) => (
              <button
                key={b.productId}
                type="button"
                className="pos-btn"
                data-testid={`writeoff-pick-${b.productName}`}
                onClick={() => {
                  setProductId(b.productId);
                  setQuery('');
                  setError(null);
                }}
              >
                {b.productName} · {qty(b.qtyOnHand, b.unit)}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <p>
            <strong data-testid="writeoff-product">{product.productName}</strong>{' '}
            <span className="pos-muted">
              ({t('ombor.col.qty')}: {qty(product.qtyOnHand, product.unit)})
            </span>{' '}
            <button
              type="button"
              className="pos-btn pos-btn-ghost"
              onClick={() => setProductId(null)}
            >
              {t('chiqarish.change')}
            </button>
          </p>
          <div className="pos-toolbar-row">
            <input
              className="pos-input"
              inputMode="decimal"
              aria-label={t('ombor.col.qty')}
              data-testid="writeoff-qty"
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
            />
            <select
              className="pos-input"
              aria-label={t('chiqarish.reason')}
              data-testid="writeoff-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value as WriteOffReason)}
            >
              {WRITE_OFF_REASONS.map((r) => (
                <option key={r} value={r}>
                  {t(`chiqarish.reason.${r}`)}
                </option>
              ))}
            </select>
            <input
              className="pos-input"
              placeholder={t('chiqarish.note')}
              maxLength={250}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              disabled={busy}
              data-testid="writeoff-submit"
              onClick={() => void submit()}
            >
              {t('chiqarish.submit')}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="pos-form-error" role="alert" data-testid="writeoff-error">
          {error}
        </p>
      )}
    </div>
  );
}

function Batches(props: {
  readonly api: HubApiClient;
  readonly balances: readonly CashierStockBalanceDto[];
  readonly onError: (err: unknown) => void;
}) {
  const { api, balances, onError } = props;
  const [batches, setBatches] = useState<readonly BatchSummaryDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const byId = useMemo(
    () => new Map<string, CashierStockBalanceDto>(balances.map((b) => [b.productId, b])),
    [balances],
  );

  useEffect(() => {
    void (async () => {
      try {
        const res = await api.listBatches();
        // Soonest expiry first; batches without a date at the end.
        setBatches(
          [...res.batches].sort(
            (a, b) =>
              Number(a.expiryDateMs ?? Number.MAX_SAFE_INTEGER) -
              Number(b.expiryDateMs ?? Number.MAX_SAFE_INTEGER),
          ),
        );
      } catch (err) {
        onError(err);
      } finally {
        setLoaded(true);
      }
    })();
  }, [api, onError]);

  const fmtDay = (ms: string | null) => {
    if (ms === null) return '—';
    const d = new Date(Number(ms));
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear())}`;
  };

  return (
    <div className="pos-card pos-card-flush" data-testid="batches-panel">
      {loaded && batches.length === 0 ? (
        <p className="pos-empty" data-testid="batches-empty">
          {t('partiya.empty')}
        </p>
      ) : (
        <table className="pos-table" data-testid="batches-table">
          <thead>
            <tr>
              <th>{t('ombor.col.product')}</th>
              <th>{t('partiya.col.number')}</th>
              <th>{t('partiya.col.expiry')}</th>
              <th className="pos-num">{t('partiya.col.left')}</th>
              <th className="pos-num">{t('ombor.col.value')}</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => {
              const p = byId.get(b.productId);
              const state = batchState(b.expiryDateMs);
              return (
                <tr key={b.id} data-testid={`batch-row-${p?.productName ?? b.productId}`}>
                  <td>{p?.productName ?? '—'}</td>
                  <td className="pos-muted">{b.batchNumber ?? '—'}</td>
                  <td>
                    {fmtDay(b.expiryDateMs)}{' '}
                    {state !== 'ok' && (
                      <span
                        className={`pos-badge pos-badge-${state === 'expired' ? 'danger' : 'warning'}`}
                      >
                        {t(`partiya.${state}`)}
                      </span>
                    )}
                  </td>
                  <td className="pos-num">{qty(b.remainingQty, p?.unit ?? 'dona')}</td>
                  <td className="pos-num pos-muted">{som(b.remainingValue)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
