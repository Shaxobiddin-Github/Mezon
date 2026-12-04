import React, { useEffect, useState } from 'react';
import type { AdminProductItemDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { type PriceChange, adminApi } from '../api-client.js';
import {
  describeApiError,
  formatDateTime,
  formatQty,
  formatSom,
  parseSomToTiyin,
  unitLabel,
} from '../utils/format.js';
import { preparePhoto } from '../utils/photo.js';
import { BranchPricesEditor } from './BranchPricesEditor.js';
import { SaleRulesEditor } from './SaleRulesEditor.js';

/** T2.7b: one product's price editor and price history (who, when, why). */
const PriceEditor: React.FC<{
  readonly product: AdminProductItemDto;
  readonly onSaved: (newPriceTiyin: string) => void;
  readonly onClose: () => void;
}> = ({ product, onSaved, onClose }) => {
  const [price, setPrice] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [history, setHistory] = useState<PriceChange[] | null>(null);

  const loadHistory = async () => {
    try {
      setHistory((await adminApi.getPriceChanges(product.id)).changes);
    } catch (err) {
      setMessage(describeApiError(err));
    }
  };

  useEffect(() => {
    void loadHistory();
  }, [product.id]);

  const save = async () => {
    const tiyin = parseSomToTiyin(price);
    if (tiyin === null) {
      setMessage(t('admin.products.invalidPrice'));
      return;
    }
    // Owner decision (2026-11-20): a zero price is allowed, but only after an explicit confirmation.
    if (BigInt(tiyin) === 0n && !window.confirm(t('admin.products.confirmFree'))) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await adminApi.changeProductPrice(product.id, {
        newPrice: tiyin,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      setMessage(res.changed ? t('admin.products.saved') : t('admin.products.unchanged'));
      if (res.changed) {
        onSaved(tiyin);
        setPrice('');
        setReason('');
        await loadHistory();
      }
    } catch (err) {
      setMessage(describeApiError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-slate-50 border-t border-slate-200 px-4 py-3 space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs text-slate-600">
          {t('admin.products.newPrice')}
          <input
            className="block mt-1 w-40 rounded border border-slate-300 px-2 py-1 text-sm"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            data-testid="price-input"
          />
        </label>
        <label className="text-xs text-slate-600 flex-1 min-w-48">
          {t('admin.products.reason')}
          <input
            className="block mt-1 w-full rounded border border-slate-300 px-2 py-1 text-sm"
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="btn btn-primary"
        >
          {t('admin.products.save')}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        >
          {t('admin.products.cancel')}
        </button>
      </div>
      {message && <p className="text-xs text-slate-700">{message}</p>}
      <div>
        <p className="text-xs font-semibold text-slate-500">{t('admin.products.history')}</p>
        {history !== null && history.length === 0 && (
          <p className="text-xs text-slate-400">{t('admin.products.historyEmpty')}</p>
        )}
        <ul className="text-xs text-slate-700 space-y-0.5">
          {(history ?? []).map((h) => (
            <li key={h.id}>
              {t('admin.products.historyRow', {
                when: formatDateTime(h.createdAtMs),
                old: formatSom(h.oldPrice),
                new: formatSom(h.newPrice),
                who: h.changedByName ?? t('admin.products.unknownUser'),
              })}
              {h.reason ? ` — ${h.reason}` : ''}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

/** C29: a product's photo: pick a new one (resized in the browser) or remove it. */
const PhotoEditor: React.FC<{
  readonly product: AdminProductItemDto;
  readonly photoUrl: string | null;
  readonly onChanged: (dataUrl: string | null) => void;
  readonly onClose: () => void;
}> = ({ product, photoUrl, onChanged, onClose }) => {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const pick = async (file: File | undefined) => {
    if (file === undefined) return;
    setBusy(true);
    setMessage(null);
    try {
      let photo: Awaited<ReturnType<typeof preparePhoto>>;
      try {
        photo = await preparePhoto(file);
      } catch {
        setMessage(t('admin.products.photoBad'));
        return;
      }
      await adminApi.setProductImage(product.id, {
        mime: photo.mime,
        dataBase64: photo.dataBase64,
      });
      onChanged(photo.dataUrl);
      setMessage(t('admin.products.photoSaved'));
    } catch (err) {
      setMessage(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await adminApi.deleteProductImage(product.id);
      onChanged(null);
      setMessage(t('admin.products.photoRemoved'));
    } catch (err) {
      setMessage(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="bg-slate-50 border-t border-slate-200 px-4 py-3 space-y-3"
      data-testid="photo-editor"
    >
      <div className="flex flex-wrap items-center gap-4">
        {photoUrl !== null ? (
          <img
            src={photoUrl}
            alt={product.name}
            className="h-32 w-32 rounded-lg border border-slate-200 bg-white object-cover"
          />
        ) : (
          <div className="grid h-32 w-32 place-items-center rounded-lg border border-dashed border-slate-300 bg-white text-xs text-slate-400">
            {t('admin.products.photoNone')}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <label className={`btn btn-primary cursor-pointer ${busy ? 'opacity-60' : ''}`}>
            {t('admin.products.photoPick')}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              disabled={busy}
              data-testid="photo-input"
              onChange={(e) => {
                void pick(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          {photoUrl !== null && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void remove()}
              className="rounded border border-slate-300 px-3 py-1.5 text-sm"
            >
              {t('admin.products.photoRemove')}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-slate-300 px-3 py-1.5 text-sm"
          >
            {t('admin.products.cancel')}
          </button>
        </div>
      </div>
      <p className="text-xs text-slate-500">{t('admin.products.photoHint')}</p>
      {message && <p className="text-xs text-slate-700">{message}</p>}
    </div>
  );
};

export const ProductsView: React.FC = () => {
  const [items, setItems] = useState<AdminProductItemDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<{
    id: string;
    kind: 'price' | 'photo' | 'branches' | 'rules';
  } | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});

  const loadPhotos = async (ids: readonly string[]) => {
    if (ids.length === 0) return;
    try {
      const res = await adminApi.getProductImages(ids);
      setPhotos((prev) => {
        const next = { ...prev };
        for (const img of res.images) {
          next[img.productId] = `data:${img.mime};base64,${img.dataBase64}`;
        }
        return next;
      });
    } catch {
      // photos are a nicety: the list works without them
    }
  };

  const toggle = (id: string, kind: 'price' | 'photo' | 'branches' | 'rules') =>
    setOpen(open !== null && open.id === id && open.kind === kind ? null : { id, kind });

  const load = async (reset: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.getProducts({
        search: search.trim() || undefined,
        cursor: reset ? undefined : (nextCursor ?? undefined),
        limit: 30,
      });
      setItems((prev) => (reset ? res.items : [...prev, ...res.items]));
      setNextCursor(res.nextCursor);
      void loadPhotos(res.items.map((x) => x.id));
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(true);
  }, [search]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="page-title">{t('admin.products.title')}</h1>
        <p className="page-subtitle">{t('admin.products.subtitle')}</p>
      </div>
      <input
        className="w-full sm:w-80 rounded border border-slate-300 px-3 py-2 text-sm"
        placeholder={t('admin.products.search')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="card divide-y divide-slate-100">
        {!loading && items.length === 0 && (
          <p className="p-4 text-sm text-slate-400">{t('admin.products.empty')}</p>
        )}
        {items.map((p) => (
          <div key={p.id}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                {photos[p.id] !== undefined ? (
                  <img
                    src={photos[p.id]}
                    alt=""
                    className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-cover"
                    data-testid="product-photo"
                  />
                ) : (
                  <div className="h-12 w-12 shrink-0 rounded-lg border border-dashed border-slate-300 bg-slate-50" />
                )}
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 truncate">{p.name}</p>
                  <p className="text-xs text-slate-500">
                    {t('admin.products.col.stock')}: {formatQty(p.currentStockMilli)}{' '}
                    {unitLabel(p.unit)}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-semibold text-slate-900">{formatSom(p.priceTiyin)}</span>
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-600"
                  data-testid="photo-open"
                  onClick={() => toggle(p.id, 'photo')}
                >
                  {t('admin.products.photo')}
                </button>
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-600"
                  onClick={() => toggle(p.id, 'price')}
                >
                  {t('admin.products.changePrice')}
                </button>
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-600"
                  data-testid="branch-prices-open"
                  onClick={() => toggle(p.id, 'branches')}
                >
                  {t('admin.branchPrices.open')}
                </button>
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-600"
                  data-testid="sale-rules-open"
                  onClick={() => toggle(p.id, 'rules')}
                >
                  {t('admin.saleRules.open')}
                </button>
              </div>
            </div>
            {open?.id === p.id && open.kind === 'photo' && (
              <PhotoEditor
                product={p}
                photoUrl={photos[p.id] ?? null}
                onClose={() => setOpen(null)}
                onChanged={(url) =>
                  setPhotos((prev) => {
                    const next = { ...prev };
                    if (url === null) delete next[p.id];
                    else next[p.id] = url;
                    return next;
                  })
                }
              />
            )}
            {open?.id === p.id && open.kind === 'branches' && (
              <BranchPricesEditor productId={p.id} onClose={() => setOpen(null)} />
            )}
            {open?.id === p.id && open.kind === 'rules' && (
              <SaleRulesEditor
                productId={p.id}
                unit={unitLabel(p.unit)}
                onClose={() => setOpen(null)}
              />
            )}
            {open?.id === p.id && open.kind === 'price' && (
              <PriceEditor
                product={p}
                onClose={() => setOpen(null)}
                onSaved={(tiyin) =>
                  setItems((prev) =>
                    prev.map((x) => (x.id === p.id ? { ...x, priceTiyin: tiyin } : x)),
                  )
                }
              />
            )}
          </div>
        ))}
      </div>
      {nextCursor && (
        <button
          type="button"
          disabled={loading}
          onClick={() => void load(false)}
          className="text-sm font-semibold text-indigo-600"
        >
          {t('admin.products.more')}
        </button>
      )}
    </div>
  );
};
