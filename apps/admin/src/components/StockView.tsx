import React, { useEffect, useMemo, useState } from 'react';
import { type I18nKey, t } from '@mezon/i18n';
import { type BranchStock, type BranchStockItem, adminApi } from '../api-client.js';
import {
  describeApiError,
  formatDateTime,
  formatSom,
  parseSomToTiyin,
  unitLabel,
} from '../utils/format.js';
import { textToMilli } from './SaleRulesEditor.js';

const RECEIVE_REASONS = ['purchase', 'initial', 'return', 'adjustment'] as const;
const WRITEOFF_REASONS = [
  'damaged',
  'broken',
  'lost',
  'personal',
  'supplier_return',
  'adjustment',
] as const;

/** Milli-units as the merchant reads them ("1.5"). */
const qtyText = (milli: string): string => {
  const n = BigInt(milli);
  const neg = n < 0n;
  const a = neg ? -n : n;
  const frac = (a % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return `${neg ? '−' : ''}${a / 1000n}${frac ? `,${frac}` : ''}`;
};

const KNOWN_REASONS = new Set([
  'initial',
  'purchase',
  'sale',
  'return',
  'supplier_return',
  'inventory',
  'adjustment',
  'damaged',
  'broken',
  'personal',
  'lost',
]);
/** A reason written by any app; an unknown one (newer kassa) is shown as it is. */
const reasonLabel = (r: string): string =>
  KNOWN_REASONS.has(r) ? t(`admin.stock.reason.${r}` as I18nKey) : r;

const keyOf = (i: { productId: string; variantId: string | null }) =>
  `${i.productId}:${i.variantId ?? ''}`;

interface Line {
  readonly key: string;
  readonly qty: string;
  readonly cost: string;
}

/**
 * Stock of a branch without a kassa: what is there, receiving goods, writing them off, and the
 * latest moves. A branch with a kassa is shown read-only (the kassa keeps its stock).
 */
export const StockView: React.FC = () => {
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);
  const [storeId, setStoreId] = useState('');
  const [data, setData] = useState<BranchStock | null>(null);
  const [kind, setKind] = useState<'receive' | 'writeoff'>('receive');
  const [reason, setReason] = useState<string>('purchase');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    adminApi
      .getStores()
      .then((r) => {
        const active = r.stores.filter((s) => s.isActive);
        setStores(active);
        if (active[0]) setStoreId(active[0].id);
      })
      .catch((err: unknown) => setError(describeApiError(err)));
  }, []);

  const load = (id: string) => {
    setData(null);
    adminApi
      .getBranchStock(id)
      .then(setData)
      .catch((err: unknown) => setError(describeApiError(err)));
  };
  useEffect(() => {
    if (storeId) load(storeId);
  }, [storeId]);

  const byKey = useMemo(
    () => new Map((data?.items ?? []).map((i) => [keyOf(i), i] as const)),
    [data],
  );
  const label = (i: BranchStockItem) => (i.variantName ? `${i.name} · ${i.variantName}` : i.name);

  const switchKind = (k: 'receive' | 'writeoff') => {
    setKind(k);
    setReason(k === 'receive' ? 'purchase' : 'damaged');
  };

  const addLine = () => {
    if (!pick || lines.some((l) => l.key === pick)) return;
    setLines([...lines, { key: pick, qty: '', cost: '' }]);
    setPick('');
  };

  const submit = async () => {
    setError(null);
    setMessage(null);
    const out = [];
    for (const l of lines) {
      const item = byKey.get(l.key);
      const qty = textToMilli(l.qty);
      if (!item || qty === null || qty === undefined) {
        setError(t('admin.stock.badQty'));
        return;
      }
      let unitCost: string | undefined;
      if (kind === 'receive') {
        const c = l.cost.trim() === '' ? '0' : parseSomToTiyin(l.cost);
        if (c === null) {
          setError(t('admin.products.invalidPrice'));
          return;
        }
        unitCost = c;
      }
      out.push({
        productId: item.productId,
        variantId: item.variantId,
        qty,
        ...(unitCost !== undefined ? { unitCost } : {}),
      });
    }
    if (out.length === 0) return;
    setBusy(true);
    try {
      await adminApi.recordBranchStock({
        storeId,
        kind,
        reason,
        note: note.trim() || null,
        lines: out,
      });
      setLines([]);
      setNote('');
      setMessage(t('admin.stock.saved'));
      load(storeId);
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const reasons = kind === 'receive' ? RECEIVE_REASONS : WRITEOFF_REASONS;
  const pickable = (data?.items ?? []).filter((i) => !i.trackBatches);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{t('admin.stock.title')}</h1>
          <p className="text-sm text-slate-500">{t('admin.stock.subtitle')}</p>
        </div>
        {stores.length > 1 && (
          <select
            className="rounded-lg border border-slate-200 px-3 py-2"
            value={storeId}
            data-testid="stock-store"
            onChange={(e) => setStoreId(e.target.value)}
          >
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
      </header>
      {error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {data === null && !error && (
        <p className="text-sm text-slate-500">{t('admin.settings.loading')}</p>
      )}
      {data?.hasKassa && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {t('admin.stock.hasKassa')}
        </p>
      )}

      {data && !data.hasKassa && (
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <div className="flex flex-wrap gap-2">
            {(['receive', 'writeoff'] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                className={`rounded-lg px-3 py-2 text-sm font-semibold ${
                  kind === k ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'
                }`}
                onClick={() => switchKind(k)}
              >
                {t(`admin.stock.${k}`)}
              </button>
            ))}
            <select
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            >
              {reasons.map((r) => (
                <option key={r} value={r}>
                  {t(`admin.stock.reason.${r}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm"
              value={pick}
              data-testid="stock-pick"
              onChange={(e) => setPick(e.target.value)}
            >
              <option value="">{t('admin.stock.pickProduct')}</option>
              {pickable.map((i) => (
                <option key={keyOf(i)} value={keyOf(i)}>
                  {label(i)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700"
              onClick={addLine}
            >
              {t('admin.stock.addLine')}
            </button>
          </div>
          {lines.length > 0 && (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="py-1 pr-2">{t('admin.stock.product')}</th>
                  <th className="py-1 pr-2">{t('admin.stock.qty')}</th>
                  {kind === 'receive' && <th className="py-1 pr-2">{t('admin.stock.unitCost')}</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, idx) => {
                  const item = byKey.get(l.key);
                  const set = (patch: Partial<Line>) =>
                    setLines(lines.map((x, i) => (i === idx ? { ...x, ...patch } : x)));
                  return (
                    <tr key={l.key} className="border-t border-slate-100">
                      <td className="py-2 pr-2">{item ? label(item) : l.key}</td>
                      <td className="py-2 pr-2">
                        <input
                          className="w-24 rounded border border-slate-300 px-2 py-1 text-base"
                          inputMode="decimal"
                          value={l.qty}
                          onChange={(e) => set({ qty: e.target.value })}
                        />{' '}
                        <span className="text-xs text-slate-500">
                          {item ? unitLabel(item.unit) : ''}
                        </span>
                      </td>
                      {kind === 'receive' && (
                        <td className="py-2 pr-2">
                          <input
                            className="w-28 rounded border border-slate-300 px-2 py-1 text-base"
                            inputMode="decimal"
                            value={l.cost}
                            onChange={(e) => set({ cost: e.target.value })}
                          />
                        </td>
                      )}
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          className="text-xs font-semibold text-red-600"
                          onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                        >
                          {t('admin.stock.removeLine')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <input
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
            placeholder={t('admin.stock.note')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {message && <p className="text-sm text-emerald-700">{message}</p>}
          <button
            type="button"
            disabled={busy || lines.length === 0}
            data-testid="stock-submit"
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
            onClick={() => void submit()}
          >
            {t('admin.stock.submit')}
          </button>
        </section>
      )}

      {data && (
        <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <h2 className="mb-2 text-base font-bold text-slate-900">{t('admin.stock.onHand')}</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-500">
                  <th className="py-1 pr-2">{t('admin.stock.product')}</th>
                  <th className="py-1 pr-2 text-right">{t('admin.stock.qty')}</th>
                  <th className="py-1 text-right">{t('admin.stock.avgCost')}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={keyOf(i)} className="border-t border-slate-100">
                    <td className="py-2 pr-2">{label(i)}</td>
                    <td
                      className={`py-2 pr-2 text-right tabular-nums ${BigInt(i.qty) < 0n ? 'text-red-600' : ''}`}
                    >
                      {qtyText(i.qty)} {unitLabel(i.unit)}
                    </td>
                    <td className="py-2 text-right tabular-nums text-slate-500">
                      {i.avgCost ? formatSom(i.avgCost) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data && data.moves.length > 0 && (
        <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <h2 className="mb-2 text-base font-bold text-slate-900">{t('admin.stock.moves')}</h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {data.moves.map((m) => (
              <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span className="min-w-0">
                  {m.name}
                  <span className="text-xs text-slate-500">
                    {' '}
                    · {reasonLabel(m.reason)} · {formatDateTime(m.createdAtMs)}
                    {m.note ? ` · ${m.note}` : ''}
                  </span>
                </span>
                <span
                  className={`tabular-nums font-semibold ${BigInt(m.qty) < 0n ? 'text-red-600' : 'text-emerald-700'}`}
                >
                  {BigInt(m.qty) > 0n ? '+' : ''}
                  {qtyText(m.qty)} {unitLabel(m.unit)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
