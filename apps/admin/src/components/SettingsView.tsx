import React, { useEffect, useMemo, useState } from 'react';
import { t } from '@mezon/i18n';
import { formatTiyinToSom, parseSomInputToTiyinString } from '@mezon/ui';
import { type JsonSchema, type MerchantSetting, adminApi } from '../api-client.js';
import { describeApiError } from '../utils/format.js';
import { BusinessProfilePanel } from './BusinessProfilePanel.js';
import { PermitsPanel } from './PermitsPanel.js';

type Kind =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'number'; readonly min?: number; readonly max?: number }
  | { readonly kind: 'choice'; readonly values: readonly string[] }
  | { readonly kind: 'multi'; readonly values: readonly string[]; readonly minItems: number }
  | { readonly kind: 'text' }
  | { readonly kind: 'json' };

/** Picks a control from the value's JSON Schema; anything unusual is edited as JSON. */
export function controlKind(schema: JsonSchema | null): Kind {
  if (schema === null) return { kind: 'json' };
  const type: string | undefined = typeof schema.type === 'string' ? schema.type : schema.type?.[0];
  if (type === 'boolean') return { kind: 'boolean' };
  if (type === 'integer' || type === 'number') {
    return { kind: 'number', min: schema.minimum, max: schema.maximum };
  }
  if (type === 'string' && Array.isArray(schema.enum)) {
    return { kind: 'choice', values: schema.enum.map(String) };
  }
  if (type === 'string') return { kind: 'text' };
  if (type === 'array' && schema.items && Array.isArray(schema.items.enum)) {
    return {
      kind: 'multi',
      values: schema.items.enum.map(String),
      minItems: schema.minItems ?? 0,
    };
  }
  return { kind: 'json' };
}

const sourceLabel = (s: MerchantSetting['source']): string =>
  s === 'store'
    ? t('admin.settings.source.store')
    : s === 'organization'
      ? t('admin.settings.source.organization')
      : t('admin.settings.source.platform');

const optionLabel = (s: MerchantSetting, v: string) => s.options?.[v] ?? v;

function showValue(s: MerchantSetting, v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? t('admin.settings.yes') : t('admin.settings.no');
  if (typeof v === 'number' && s.unit === 'money') {
    return `${formatTiyinToSom(String(v))} ${t('common.currency')}`;
  }
  if (Array.isArray(v)) return v.map((x) => optionLabel(s, String(x))).join(', ');
  if (typeof v === 'string') return optionLabel(s, v);
  return JSON.stringify(v);
}

/** Editor for one setting: the value in force, where it comes from, and a form to change it. */
const SettingRow: React.FC<{
  readonly setting: MerchantSetting;
  readonly storeId: string | null;
  readonly onSaved: (s: MerchantSetting) => void;
}> = ({ setting, storeId, onSaved }) => {
  const kind = useMemo(() => controlKind(setting.schema), [setting.schema]);
  const own = storeId ? setting.storeValue : setting.organizationValue;
  const canHere = setting.scopes.includes(storeId ? 'store' : 'organization');
  const [draft, setDraft] = useState<unknown>(own ?? setting.value);
  const [text, setText] = useState(() => toText(kind, setting, own ?? setting.value));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(own ?? setting.value);
    setText(toText(kind, setting, own ?? setting.value));
  }, [own, setting, kind]);

  const save = async (value: unknown) => {
    setBusy(true);
    setError(null);
    try {
      const res = await adminApi.setMerchantSetting(setting.key, value, storeId);
      if (res.setting) onSaved(res.setting);
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (kind.kind === 'number') {
      const n =
        setting.unit === 'money' ? Number(parseSomInputToTiyinString(text)) : Number(text.trim());
      if (!Number.isFinite(n)) {
        setError(t('admin.settings.badNumber'));
        return;
      }
      void save(n);
    } else if (kind.kind === 'text') {
      void save(text);
    } else if (kind.kind === 'json') {
      try {
        void save(JSON.parse(text) as unknown);
      } catch {
        setError(t('admin.settings.badJson'));
      }
    } else {
      void save(draft);
    }
  };

  return (
    <div
      className="space-y-3 border-t border-slate-100 py-4 first:border-t-0"
      data-testid={`setting-${setting.key}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900">{setting.title}</h3>
          {setting.hint && <p className="text-xs text-slate-500">{setting.hint}</p>}
        </div>
        <div className="text-right text-xs text-slate-500">
          <div className="font-semibold text-slate-800">{showValue(setting, setting.value)}</div>
          <div>{sourceLabel(setting.source)}</div>
        </div>
      </div>

      {!canHere ? (
        <p className="text-xs text-slate-500">
          {storeId ? t('admin.settings.orgOnly') : t('admin.settings.storeOnly')}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {kind.kind === 'boolean' && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={draft === true}
                onChange={(e) => setDraft(e.target.checked)}
              />
              {t('admin.settings.enabled')}
            </label>
          )}
          {kind.kind === 'choice' && (
            <select
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
              value={String(draft)}
              onChange={(e) => setDraft(e.target.value)}
            >
              {kind.values.map((v) => (
                <option key={v} value={v}>
                  {optionLabel(setting, v)}
                </option>
              ))}
            </select>
          )}
          {kind.kind === 'multi' && (
            <div className="flex flex-wrap gap-3">
              {kind.values.map((v) => {
                const list = Array.isArray(draft) ? (draft as unknown[]).map(String) : [];
                const on = list.includes(v);
                return (
                  <label key={v} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      checked={on}
                      onChange={() => setDraft(on ? list.filter((x) => x !== v) : [...list, v])}
                    />
                    {optionLabel(setting, v)}
                  </label>
                );
              })}
            </div>
          )}
          {(kind.kind === 'number' || kind.kind === 'text') && (
            <input
              className="w-48 rounded-lg border border-slate-200 px-3 py-2 text-base"
              inputMode={kind.kind === 'number' ? 'decimal' : 'text'}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          {kind.kind === 'json' && (
            <textarea
              className="h-28 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          <button
            type="button"
            disabled={busy}
            className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            onClick={submit}
          >
            {t('admin.settings.save')}
          </button>
          {own !== null && own !== undefined && (
            <button
              type="button"
              disabled={busy}
              className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-60"
              onClick={() => void save(null)}
            >
              {storeId ? t('admin.settings.useOrg') : t('admin.settings.useDefault')}
            </button>
          )}
        </div>
      )}
      {error && <p className="text-xs font-semibold text-red-600">{error}</p>}
    </div>
  );
};

function toText(kind: Kind, s: MerchantSetting, v: unknown): string {
  if (kind.kind === 'number' && typeof v === 'number') {
    return s.unit === 'money' ? formatTiyinToSom(String(v)).replace(/\s/g, '') : String(v);
  }
  if (kind.kind === 'text') return typeof v === 'string' ? v : '';
  if (kind.kind === 'json') return JSON.stringify(v, null, 2);
  return '';
}

/**
 * The merchant's own rules (how orders are handed over, minimum order, payment methods, ...):
 * for the whole business, or for one branch, which then wins over the business value.
 */
export const SettingsView: React.FC = () => {
  const [stores, setStores] = useState<{ id: string; name: string }[]>([]);
  const [storeId, setStoreId] = useState<string>('');
  const [settings, setSettings] = useState<MerchantSetting[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    adminApi
      .getStores()
      .then((r) => setStores(r.stores.filter((s) => s.isActive)))
      .catch(() => setStores([]));
  }, []);

  useEffect(() => {
    setSettings(null);
    setError(null);
    adminApi
      .getMerchantSettings(storeId || null)
      .then((r) => setSettings(r.settings))
      .catch((err: unknown) => setError(describeApiError(err)));
  }, [storeId, reload]);

  const groups = useMemo(() => {
    const map = new Map<string, MerchantSetting[]>();
    for (const s of settings ?? []) map.set(s.group, [...(map.get(s.group) ?? []), s]);
    return [...map.entries()];
  }, [settings]);

  const replace = (next: MerchantSetting) =>
    setSettings((cur) => (cur ?? []).map((s) => (s.key === next.key ? next : s)));

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{t('admin.settings.title')}</h1>
          <p className="text-sm text-slate-500">{t('admin.settings.subtitle')}</p>
        </div>
        {stores.length > 0 && (
          <label className="text-sm">
            <span className="mb-1 block font-semibold text-slate-700">
              {t('admin.settings.scope')}
            </span>
            <select
              className="rounded-lg border border-slate-200 px-3 py-2"
              value={storeId}
              data-testid="settings-scope"
              onChange={(e) => setStoreId(e.target.value)}
            >
              <option value="">{t('admin.settings.wholeBusiness')}</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      <BusinessProfilePanel onApplied={() => setReload((n) => n + 1)} />
      {error && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {settings === null && !error && (
        <p className="text-sm text-slate-500">{t('admin.settings.loading')}</p>
      )}
      {groups.map(([group, items]) => (
        <section key={group} className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <h2 className="mb-1 text-base font-bold text-slate-900">{group}</h2>
          {items.map((s) => (
            <SettingRow key={s.key} setting={s} storeId={storeId || null} onSaved={replace} />
          ))}
        </section>
      ))}
      <PermitsPanel />
    </div>
  );
};
