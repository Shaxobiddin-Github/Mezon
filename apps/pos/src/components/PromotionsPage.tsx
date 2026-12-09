import type { CategorySummaryDto, ProductSummaryDto, PromotionSummaryDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { formatTiyinToSom } from '@mezon/ui';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { describeHubError } from '../utils/error-text.js';
import { type PromoForm, promoRequest, promoRunning } from '../utils/promo-form.js';
import { localBusinessDate } from '../utils/report-helpers.js';
import { Icon } from './Icon.js';

function som(tiyin: string): string {
  return `${formatTiyinToSom(BigInt(tiyin))} ${t('common.currency')}`;
}

function day(ms: string | null): string {
  if (ms === null) return '…';
  const d = new Date(Number(ms));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear())}`;
}

/** "10% chegirma", "5 000 so'm arzon", "2 ta olsa 1 ta tekin". */
function describe(p: PromotionSummaryDto): string {
  if (p.type === 'percent' && p.discountPercentBp !== null) {
    const pct = p.discountPercentBp / 100;
    return t('aksiya.desc.percent', { n: String(pct).replace('.', ',') });
  }
  if (p.type === 'fixed_amount' && p.discountAmount !== null) {
    return t('aksiya.desc.amount', { sum: som(p.discountAmount) });
  }
  return t('aksiya.desc.bxgy', { buy: p.buyQty ?? 0, free: p.freeQty ?? 0 });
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

const emptyForm = (): PromoForm => ({
  name: '',
  type: 'percent',
  scope: 'product',
  productId: null,
  categoryId: null,
  percent: '10',
  amount: '',
  buyQty: '2',
  freeQty: '1',
  startDate: localBusinessDate(),
  endDate: '',
});

/**
 * C38: the owner/manager creates price promotions the kassa applies by itself: a percent off,
 * a fixed amount off per unit, or "buy N, get M free", for one product, a category or all.
 */
export function PromotionsPage(props: {
  readonly api: HubApiClient;
  readonly onError: (err: unknown) => void;
}) {
  const { api, onError } = props;
  const [promos, setPromos] = useState<readonly PromotionSummaryDto[]>([]);
  const [categories, setCategories] = useState<readonly CategorySummaryDto[]>([]);
  const [productNames, setProductNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.listPromotions();
      setPromos(res.promotions);
      const ids = res.promotions.flatMap((p) => (p.targetProductId ? [p.targetProductId] : []));
      if (ids.length > 0) {
        const names = new Map<string, string>();
        for (const id of new Set(ids)) {
          try {
            names.set(id, (await api.getProduct(id)).product.name);
          } catch {
            names.set(id, '—');
          }
        }
        setProductNames(names);
      }
    } catch (err) {
      onError(err);
    }
  }, [api, onError]);

  useEffect(() => {
    void load();
    api.listCategories().then(
      (res) => setCategories(res.categories),
      () => setCategories([]),
    );
  }, [api, load]);

  const catNames = useMemo(
    () => new Map(categories.map((c) => [c.id as string, c.name])),
    [categories],
  );

  const toggle = async (p: PromotionSummaryDto) => {
    try {
      await api.updatePromotion(p.id, { isActive: !p.isActive });
      setNotice(t(p.isActive ? 'aksiya.stopped' : 'aksiya.started', { name: p.name }));
      await load();
    } catch (err) {
      onError(err);
    }
  };

  const remove = async (p: PromotionSummaryDto) => {
    if (!window.confirm(t('aksiya.deleteConfirm', { name: p.name }))) return;
    try {
      await api.deletePromotion(p.id);
      setNotice(t('aksiya.deleted', { name: p.name }));
      await load();
    } catch (err) {
      onError(err);
    }
  };

  return (
    <section className="pos-page" data-testid="promotions-page">
      <header className="pos-page-header">
        <div>
          <h2 className="pos-page-title pos-title-icon">
            <Icon name="percent" />
            {t('aksiya.title')}
          </h2>
          <p className="pos-page-subtitle">{t('aksiya.subtitle')}</p>
        </div>
        {!creating && (
          <button
            type="button"
            className="pos-btn pos-btn-primary pos-title-icon"
            data-testid="aksiya-new-btn"
            onClick={() => {
              setNotice(null);
              setCreating(true);
            }}
          >
            <Icon name="plus" />
            {t('aksiya.new')}
          </button>
        )}
      </header>

      {notice && (
        <div className="pos-success-banner" role="status" data-testid="aksiya-notice">
          {notice}
        </div>
      )}

      {creating && (
        <NewPromotion
          api={api}
          categories={categories}
          onCancel={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false);
            setNotice(t('aksiya.created', { name }));
            void load();
          }}
        />
      )}

      <div className="pos-card pos-card-flush">
        {promos.length === 0 ? (
          <p className="pos-empty" data-testid="aksiya-empty">
            {t('aksiya.empty')}
          </p>
        ) : (
          <table className="pos-table" data-testid="aksiya-table">
            <thead>
              <tr>
                <th>{t('aksiya.col.name')}</th>
                <th>{t('aksiya.col.what')}</th>
                <th>{t('aksiya.col.for')}</th>
                <th>{t('aksiya.col.dates')}</th>
                <th>{t('aksiya.col.status')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {promos.map((p) => {
                const running = promoRunning(p);
                const target =
                  p.scope === 'all'
                    ? t('aksiya.scope.all')
                    : p.scope === 'category'
                      ? (catNames.get(p.targetCategoryId ?? '') ?? '—')
                      : (productNames.get(p.targetProductId ?? '') ?? '—');
                return (
                  <tr key={p.id} data-testid={`aksiya-row-${p.name}`}>
                    <td>
                      <strong>{p.name}</strong>
                    </td>
                    <td>{describe(p)}</td>
                    <td>{target}</td>
                    <td className="pos-muted">
                      {day(p.startsAtMs)} – {day(p.endsAtMs)}
                    </td>
                    <td>
                      <span className={`pos-badge pos-badge-${running ? 'success' : 'warning'}`}>
                        {t(
                          running ? 'aksiya.running' : p.isActive ? 'aksiya.waiting' : 'aksiya.off',
                        )}
                      </span>
                    </td>
                    <td className="pos-num">
                      <div className="pos-detail-actions">
                        <button
                          type="button"
                          className="pos-btn"
                          data-testid={`aksiya-toggle-${p.name}`}
                          onClick={() => void toggle(p)}
                        >
                          {t(p.isActive ? 'aksiya.stop' : 'aksiya.start')}
                        </button>
                        <button
                          type="button"
                          className="pos-btn pos-btn-danger-soft"
                          onClick={() => void remove(p)}
                        >
                          <Icon name="trash" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function NewPromotion(props: {
  readonly api: HubApiClient;
  readonly categories: readonly CategorySummaryDto[];
  readonly onCancel: () => void;
  readonly onCreated: (name: string) => void;
}) {
  const { api, categories } = props;
  const [form, setForm] = useState<PromoForm>(emptyForm);
  const [productName, setProductName] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly ProductSummaryDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<PromoForm>) => setForm((f) => ({ ...f, ...patch }));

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
    const res = promoRequest(form);
    if (!res.ok) {
      setError(t(res.error));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.createPromotion(res.body);
      props.onCreated(res.body.name);
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pos-card" data-testid="aksiya-form">
      <Field id="aksiya-name" label={t('aksiya.field.name')}>
        <input
          id="aksiya-name"
          className="pos-input"
          placeholder={t('aksiya.namePlaceholder')}
          data-testid="aksiya-name"
          value={form.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      </Field>
      <div className="pos-toolbar-row">
        <Field id="aksiya-type" label={t('aksiya.field.type')}>
          <select
            id="aksiya-type"
            className="pos-input"
            data-testid="aksiya-type"
            value={form.type}
            onChange={(e) => set({ type: e.target.value as PromoForm['type'] })}
          >
            <option value="percent">{t('aksiya.type.percent')}</option>
            <option value="fixed_amount">{t('aksiya.type.amount')}</option>
            <option value="buy_x_get_y">{t('aksiya.type.bxgy')}</option>
          </select>
        </Field>
        {form.type === 'percent' && (
          <Field id="aksiya-percent" label={t('aksiya.field.percent')}>
            <input
              id="aksiya-percent"
              className="pos-input"
              inputMode="decimal"
              data-testid="aksiya-percent"
              value={form.percent}
              onChange={(e) => set({ percent: e.target.value })}
            />
          </Field>
        )}
        {form.type === 'fixed_amount' && (
          <Field id="aksiya-amount" label={t('aksiya.field.amount')}>
            <input
              id="aksiya-amount"
              className="pos-input"
              inputMode="decimal"
              data-testid="aksiya-amount"
              value={form.amount}
              onChange={(e) => set({ amount: e.target.value })}
            />
          </Field>
        )}
        {form.type === 'buy_x_get_y' && (
          <>
            <Field id="aksiya-buy" label={t('aksiya.field.buy')}>
              <input
                id="aksiya-buy"
                className="pos-input"
                inputMode="numeric"
                data-testid="aksiya-buy"
                value={form.buyQty}
                onChange={(e) => set({ buyQty: e.target.value })}
              />
            </Field>
            <Field id="aksiya-free" label={t('aksiya.field.free')}>
              <input
                id="aksiya-free"
                className="pos-input"
                inputMode="numeric"
                data-testid="aksiya-free"
                value={form.freeQty}
                onChange={(e) => set({ freeQty: e.target.value })}
              />
            </Field>
          </>
        )}
      </div>

      <Field id="aksiya-scope" label={t('aksiya.field.scope')}>
        <select
          id="aksiya-scope"
          className="pos-input"
          data-testid="aksiya-scope"
          value={form.scope}
          onChange={(e) => set({ scope: e.target.value as PromoForm['scope'] })}
        >
          <option value="product">{t('aksiya.scope.product')}</option>
          <option value="category">{t('aksiya.scope.category')}</option>
          <option value="all">{t('aksiya.scope.all')}</option>
        </select>
      </Field>
      {form.scope === 'product' &&
        (productName !== null ? (
          <p>
            <strong data-testid="aksiya-product">{productName}</strong>{' '}
            <button
              type="button"
              className="pos-btn pos-btn-ghost"
              onClick={() => {
                setProductName(null);
                set({ productId: null });
              }}
            >
              {t('chiqarish.change')}
            </button>
          </p>
        ) : (
          <>
            <input
              className="pos-input pos-input-search"
              placeholder={t('kirim.searchHint')}
              data-testid="aksiya-product-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="pos-toolbar-row">
              {found.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="pos-btn"
                  data-testid={`aksiya-pick-${p.name}`}
                  onClick={() => {
                    set({ productId: p.id });
                    setProductName(p.name);
                    setQuery('');
                    setFound([]);
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </>
        ))}
      {form.scope === 'category' && (
        <select
          className="pos-input"
          aria-label={t('aksiya.scope.category')}
          data-testid="aksiya-category"
          value={form.categoryId ?? ''}
          onChange={(e) => set({ categoryId: e.target.value === '' ? null : e.target.value })}
        >
          <option value="">{t('aksiya.pickCategory')}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      )}

      <div className="pos-toolbar-row">
        <Field id="aksiya-start" label={t('aksiya.field.start')}>
          <input
            id="aksiya-start"
            type="date"
            className="pos-input"
            value={form.startDate}
            onChange={(e) => set({ startDate: e.target.value })}
          />
        </Field>
        <Field id="aksiya-end" label={t('aksiya.field.end')}>
          <input
            id="aksiya-end"
            type="date"
            className="pos-input"
            data-testid="aksiya-end"
            value={form.endDate}
            onChange={(e) => set({ endDate: e.target.value })}
          />
        </Field>
      </div>

      {error && (
        <p className="pos-form-error" role="alert" data-testid="aksiya-error">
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
          data-testid="aksiya-submit"
          onClick={() => void submit()}
        >
          {t('aksiya.submit')}
        </button>
      </div>
    </div>
  );
}
