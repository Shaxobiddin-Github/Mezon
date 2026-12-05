import React, { useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import { type BranchPrices, adminApi } from '../api-client.js';
import { describeApiError, formatSom, parseSomToTiyin } from '../utils/format.js';

interface Row {
  readonly storeId: string;
  readonly storeName: string;
  readonly variantId: string | null;
  readonly label: string;
  /** Organization price of the product or variant (tiyin). */
  readonly basePrice: string;
}

/**
 * A product's price and availability per branch. An empty price means the organization price;
 * "on sale" off takes the product off the branch's online window (stop list).
 */
export const BranchPricesEditor: React.FC<{
  readonly productId: string;
  readonly onClose: () => void;
}> = ({ productId, onClose }) => {
  const [data, setData] = useState<BranchPrices | null>(null);
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    try {
      const [prices, st] = await Promise.all([
        adminApi.getBranchPrices(productId),
        adminApi.getStores(),
      ]);
      setData(prices);
      setStores(st.stores.filter((s) => s.isActive));
    } catch (err) {
      setMessage(describeApiError(err));
    }
  };

  useEffect(() => {
    void load();
  }, [productId]);

  if (data === null) {
    return (
      <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
        {message ?? t('admin.settings.loading')}
      </div>
    );
  }

  const rows: Row[] = stores.flatMap((s): Row[] =>
    data.variants.length === 0
      ? [
          {
            storeId: s.id,
            storeName: s.name,
            variantId: null,
            label: '',
            basePrice: data.salePrice,
          },
        ]
      : data.variants.map((v) => ({
          storeId: s.id,
          storeName: s.name,
          variantId: v.id,
          label: v.name,
          basePrice: v.salePrice ?? data.salePrice,
        })),
  );
  const keyOf = (r: Row) => `${r.storeId}:${r.variantId ?? ''}`;
  const overrideOf = (r: Row) =>
    data.overrides.find((o) => o.storeId === r.storeId && o.variantId === r.variantId) ?? null;

  const save = async (r: Row, isAvailable: boolean, priceText: string) => {
    let salePrice: string | null = null;
    if (priceText.trim() !== '') {
      salePrice = parseSomToTiyin(priceText);
      if (salePrice === null) {
        setMessage(t('admin.products.invalidPrice'));
        return;
      }
    }
    setBusy(keyOf(r));
    setMessage(null);
    try {
      await adminApi.setBranchPrice(productId, r.storeId, {
        variantId: r.variantId,
        salePrice,
        isAvailable,
      });
      await load();
      setDrafts((d) => {
        const next = { ...d };
        delete next[keyOf(r)];
        return next;
      });
      setMessage(t('admin.products.saved'));
    } catch (err) {
      setMessage(describeApiError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="space-y-2 border-t border-slate-200 bg-slate-50 px-4 py-3"
      data-testid="branch-prices"
    >
      <p className="text-xs text-slate-500">{t('admin.branchPrices.hint')}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-slate-500">
              <th className="py-1 pr-2">{t('admin.branchPrices.branch')}</th>
              <th className="py-1 pr-2">{t('admin.branchPrices.base')}</th>
              <th className="py-1 pr-2">{t('admin.branchPrices.price')}</th>
              <th className="py-1 pr-2">{t('admin.branchPrices.onSale')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const o = overrideOf(r);
              const k = keyOf(r);
              const draft =
                drafts[k] ?? (o?.salePrice ? formatSom(o.salePrice).replace(/[^\d,.]/g, '') : '');
              const available = o?.isAvailable ?? true;
              return (
                <tr key={k} className="border-t border-slate-200">
                  <td className="py-2 pr-2">
                    {r.storeName}
                    {r.label && <span className="text-slate-500"> · {r.label}</span>}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-2 text-slate-500">
                    {formatSom(r.basePrice)}
                  </td>
                  <td className="py-2 pr-2">
                    <input
                      className="w-32 rounded border border-slate-300 px-2 py-1 text-base"
                      inputMode="decimal"
                      placeholder={t('admin.branchPrices.same')}
                      value={draft}
                      onChange={(e) => setDrafts((d) => ({ ...d, [k]: e.target.value }))}
                    />
                  </td>
                  <td className="py-2 pr-2">
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      checked={available}
                      disabled={busy === k}
                      onChange={(e) => void save(r, e.target.checked, draft)}
                    />
                  </td>
                  <td className="py-2 text-right">
                    <button
                      type="button"
                      className="text-xs font-semibold text-indigo-600 disabled:opacity-50"
                      disabled={busy === k}
                      onClick={() => void save(r, available, draft)}
                    >
                      {t('admin.products.save')}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {message && <p className="text-xs text-slate-700">{message}</p>}
      <button
        type="button"
        onClick={onClose}
        className="rounded border border-slate-300 px-3 py-1.5 text-sm"
      >
        {t('admin.products.cancel')}
      </button>
    </div>
  );
};
