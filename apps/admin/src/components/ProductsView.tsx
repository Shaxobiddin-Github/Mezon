import React, { useEffect, useState } from 'react';
import type { AdminProductItemDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import {
  AdminApiError,
  type CatalogCategory,
  type PriceChange,
  type ProductDetail,
  type ProductFormBody,
  adminApi,
} from '../api-client.js';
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

const UNITS = ['dona', 'kg', 'g', 'litr', 'metr', 'm2', 'qadoq'] as const;

/** A failed catalog write, in words the owner can act on. */
function describeWriteError(err: unknown): string {
  if (err instanceof AdminApiError && err.status === 409) return t('admin.products.form.conflict');
  if (err instanceof AdminApiError && err.status === 400) return t('admin.products.form.invalid');
  return describeApiError(err);
}

/**
 * Product form: a new product, or the editable fields of an existing one. Lets a business without
 * a kassa keep its whole catalog in the cabinet.
 */
const ProductForm: React.FC<{
  readonly product: AdminProductItemDto | null;
  readonly detail: ProductDetail | null;
  readonly categories: readonly CatalogCategory[];
  readonly onSaved: () => void;
  readonly onClose: () => void;
}> = ({ product, detail, categories, onSaved, onClose }) => {
  const isNew = product === null;
  const [name, setName] = useState(detail?.name ?? product?.name ?? '');
  const [price, setPrice] = useState(
    product === null ? '' : formatTiyinForInput(product.priceTiyin),
  );
  const [unit, setUnit] = useState(detail?.unit ?? product?.unit ?? 'dona');
  const [category, setCategory] = useState(detail?.categoryName ?? '');
  const [sku, setSku] = useState(detail?.sku ?? '');
  const [barcode, setBarcode] = useState('');
  const [unlimited, setUnlimited] = useState(detail?.unlimited ?? true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    if (name.trim().length === 0) {
      setMessage(t('admin.products.form.nameRequired'));
      return;
    }
    const tiyin = parseSomToTiyin(price);
    if (tiyin === null) {
      setMessage(t('admin.products.invalidPrice'));
      return;
    }
    if (BigInt(tiyin) === 0n && !window.confirm(t('admin.products.confirmFree'))) return;
    const body: ProductFormBody = {
      name: name.trim(),
      unit,
      categoryName: category.trim(),
      sku: sku.trim() === '' ? null : sku.trim(),
      unlimited,
    };
    // Variant prices are changed at the kassa; the price field is left out for such a product.
    if (detail?.hasVariants !== true) body.price = tiyin;
    if (isNew && barcode.trim() !== '') body.barcodes = [barcode.trim()];
    setSaving(true);
    setMessage(null);
    try {
      if (isNew) await adminApi.createProduct(body);
      else await adminApi.updateProduct(product.id, body);
      onSaved();
    } catch (err) {
      setMessage(describeWriteError(err));
    } finally {
      setSaving(false);
    }
  };

  const field = 'block mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm';
  return (
    <div
      className="bg-slate-50 border-t border-slate-200 px-4 py-3 space-y-3"
      data-testid="product-form"
    >
      <p className="text-sm font-semibold text-slate-800">
        {isNew ? t('admin.products.form.titleNew') : t('admin.products.form.titleEdit')}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-slate-600 sm:col-span-2">
          {t('admin.products.form.name')}
          <input
            className={field}
            maxLength={200}
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-testid="product-name"
          />
        </label>
        <label className="text-xs text-slate-600">
          {t('admin.products.form.price')}
          <input
            className={field}
            inputMode="decimal"
            value={price}
            disabled={detail?.hasVariants === true}
            onChange={(e) => setPrice(e.target.value)}
            data-testid="product-price"
          />
        </label>
        <label className="text-xs text-slate-600">
          {t('admin.products.form.unit')}
          <select className={field} value={unit} onChange={(e) => setUnit(e.target.value)}>
            {UNITS.map((u) => (
              <option key={u} value={u}>
                {unitLabel(u)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-slate-600">
          {t('admin.products.form.category')}
          <input
            className={field}
            list="catalog-categories"
            maxLength={120}
            placeholder={t('admin.products.form.categoryHint')}
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          />
          <datalist id="catalog-categories">
            {categories.map((c) => (
              <option key={c.id} value={c.name} />
            ))}
          </datalist>
        </label>
        <label className="text-xs text-slate-600">
          {t('admin.products.form.sku')}
          <input
            className={field}
            maxLength={64}
            value={sku}
            onChange={(e) => setSku(e.target.value)}
          />
        </label>
        {isNew && (
          <label className="text-xs text-slate-600">
            {t('admin.products.form.barcode')}
            <input
              className={field}
              maxLength={128}
              value={barcode}
              onChange={(e) => setBarcode(e.target.value)}
            />
          </label>
        )}
        <label className="flex items-start gap-2 text-sm text-slate-700 sm:col-span-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={unlimited}
            onChange={(e) => setUnlimited(e.target.checked)}
            data-testid="product-unlimited"
          />
          <span>
            {t('admin.products.form.unlimited')}
            <span className="block text-xs text-slate-500">
              {t('admin.products.form.unlimitedHint')}
            </span>
          </span>
        </label>
      </div>
      {detail?.hasVariants === true && (
        <p className="text-xs text-amber-700">{t('admin.products.form.variants')}</p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="btn btn-primary"
          data-testid="product-save"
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
      {message && <p className="text-xs text-red-600">{message}</p>}
    </div>
  );
};

/** Tiyin as so'm for an input field (`1250050` → `12500.5`), without float math. */
function formatTiyinForInput(tiyin: string): string {
  try {
    const v = BigInt(tiyin);
    const whole = (v / 100n).toString();
    const frac = (v % 100n).toString().padStart(2, '0').replace(/0+$/, '');
    return frac === '' ? whole : `${whole}.${frac}`;
  } catch {
    return '';
  }
}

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
    kind: 'price' | 'photo' | 'edit' | 'branches' | 'rules';
  } | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [details, setDetails] = useState<Record<string, ProductDetail>>({});
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDetails = async (ids: readonly string[]) => {
    if (ids.length === 0) return;
    try {
      const res = await adminApi.getProductDetails(ids);
      setDetails((prev) => {
        const next = { ...prev };
        for (const d of res.items) next[d.productId] = d;
        return next;
      });
    } catch {
      // the list works without them; the form falls back to the list's fields
    }
  };

  const loadCategories = async () => {
    try {
      setCategories((await adminApi.getCategories()).categories);
    } catch {
      setCategories([]);
    }
  };

  const remove = async (p: AdminProductItemDto) => {
    if (!window.confirm(t('admin.products.confirmDelete', { name: p.name }))) return;
    setError(null);
    try {
      await adminApi.deleteProduct(p.id);
      setItems((prev) => prev.filter((x) => x.id !== p.id));
      setNotice(t('admin.products.deleted'));
    } catch (err) {
      setError(describeWriteError(err));
    }
  };

  const afterSave = (msgKey: 'admin.products.form.created' | 'admin.products.form.saved') => {
    setAdding(false);
    setOpen(null);
    setNotice(t(msgKey));
    void loadCategories();
    void load(true);
  };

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

  const toggle = (id: string, kind: 'price' | 'photo' | 'edit' | 'branches' | 'rules') =>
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
      void loadDetails(res.items.map((x) => x.id));
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(true);
  }, [search]);

  useEffect(() => {
    void loadCategories();
  }, []);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">{t('admin.products.title')}</h1>
          <p className="page-subtitle">{t('admin.products.subtitle')}</p>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="product-add"
          onClick={() => {
            setAdding(!adding);
            setNotice(null);
          }}
        >
          {t('admin.products.add')}
        </button>
      </div>
      {adding && (
        <div className="card">
          <ProductForm
            product={null}
            detail={null}
            categories={categories}
            onClose={() => setAdding(false)}
            onSaved={() => afterSave('admin.products.form.created')}
          />
        </div>
      )}
      {notice && <p className="text-sm text-emerald-700">{notice}</p>}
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
                    {details[p.id]?.categoryName ? `${details[p.id].categoryName} · ` : ''}
                    {details[p.id]?.unlimited === true
                      ? t('admin.products.stockUnlimited')
                      : `${t('admin.products.col.stock')}: ${formatQty(p.currentStockMilli)} ${unitLabel(p.unit)}`}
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
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-600"
                  data-testid="product-edit"
                  onClick={() => toggle(p.id, 'edit')}
                >
                  {t('admin.products.edit')}
                </button>
                <button
                  type="button"
                  className="text-xs font-semibold text-red-600"
                  data-testid="product-delete"
                  onClick={() => void remove(p)}
                >
                  {t('admin.products.delete')}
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
            {open?.id === p.id && open.kind === 'edit' && (
              <ProductForm
                product={p}
                detail={details[p.id] ?? null}
                categories={categories}
                onClose={() => setOpen(null)}
                onSaved={() => afterSave('admin.products.form.saved')}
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
