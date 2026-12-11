import type { BusinessModule, BusinessModuleInfoDto, BusinessTypeDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useCallback, useEffect, useState } from 'react';
import { platformApi } from './api.js';
import { askReason, describePlatformError } from './shared.js';

const input = 'rounded-lg border border-slate-200 px-2 py-1.5 text-sm';

/** A value as the panel shows it: short JSON. */
export function showValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const text = JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

/** The text typed into a setting's editor → its value; undefined when it is not valid JSON. */
export function parseValue(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Stage 10: business types (templates of modules) made in the panel, without a release. A type's
 * settings preset is written to a merchant's own settings when it picks the type (only keys it
 * has not set itself); the server refuses keys a merchant could not set.
 */
export const PlatformBusinessTypesView: React.FC = () => {
  const [types, setTypes] = useState<readonly BusinessTypeDto[] | null>(null);
  const [catalog, setCatalog] = useState<readonly BusinessModuleInfoDto[]>([]);
  const [editing, setEditing] = useState<BusinessTypeDto | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await platformApi.getBusinessTypes();
      setTypes(r.businessTypes);
      setCatalog(r.moduleCatalog);
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const done = (changed: boolean) => {
    setEditing(null);
    if (changed) void load();
  };
  const moduleName = (key: string) => catalog.find((c) => c.key === key)?.name['uz-Latn'] ?? key;

  return (
    <div className="space-y-4" data-testid="platform-business-types">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">{t('platform.types.subtitle')}</p>
        {editing === null && (
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            + {t('platform.types.add')}
          </button>
        )}
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {editing === 'new' && <TypeForm type={null} catalog={catalog} onDone={done} />}
      {(types ?? []).map((x) =>
        editing !== 'new' && editing?.key === x.key ? (
          <TypeForm key={x.key} type={x} catalog={catalog} onDone={done} />
        ) : (
          <button
            key={x.key}
            type="button"
            className={`card flex w-full flex-col gap-1 p-4 text-left hover:bg-slate-50 ${x.isActive ? '' : 'opacity-60'}`}
            onClick={() => setEditing(x)}
          >
            <span className="font-semibold text-slate-900">
              {x.name['uz-Latn']} <span className="font-mono text-xs text-slate-500">{x.key}</span>
              {!x.isActive && ` · ${t('platform.types.off')}`}
            </span>
            <span className="text-xs text-slate-600">{x.modules.map(moduleName).join(', ')}</span>
            {Object.keys(x.settingsPreset).length > 0 && (
              <span className="font-mono text-xs text-slate-500">
                {showValue(x.settingsPreset)}
              </span>
            )}
          </button>
        ),
      )}
    </div>
  );
};

const TypeForm: React.FC<{
  readonly type: BusinessTypeDto | null;
  readonly catalog: readonly BusinessModuleInfoDto[];
  readonly onDone: (changed: boolean) => void;
}> = ({ type, catalog, onDone }) => {
  const [key, setKey] = useState(type?.key ?? '');
  const [uz, setUz] = useState(type?.name['uz-Latn'] ?? '');
  const [cyrl, setCyrl] = useState(type?.name['uz-Cyrl'] ?? '');
  const [ru, setRu] = useState(type?.name.ru ?? '');
  const [modules, setModules] = useState<readonly BusinessModule[]>(type?.modules ?? []);
  const [docs, setDocs] = useState((type?.requiredDocuments ?? []).join(', '));
  const [preset, setPreset] = useState(JSON.stringify(type?.settingsPreset ?? {}, null, 1));
  const [sortOrder, setSortOrder] = useState(String(type?.sortOrder ?? 100));
  const [active, setActive] = useState(type?.isActive ?? true);
  const [msg, setMsg] = useState<string | null>(null);

  const toggle = (m: BusinessModule) =>
    setModules((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m]));

  const save = async () => {
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) {
      setMsg(t('platform.types.badKey'));
      return;
    }
    const presetValue = parseValue(preset);
    if (typeof presetValue !== 'object' || presetValue === null || Array.isArray(presetValue)) {
      setMsg(t('platform.settings.badJson'));
      return;
    }
    const reason = askReason(t('platform.types.confirm', { key }));
    if (reason === null) return;
    try {
      await platformApi.saveBusinessType({
        key,
        name: {
          'uz-Latn': uz.trim(),
          ...(cyrl.trim() ? { 'uz-Cyrl': cyrl.trim() } : {}),
          ...(ru.trim() ? { ru: ru.trim() } : {}),
        },
        modules: [...modules],
        requiredDocuments: docs
          .split(',')
          .map((d) => d.trim())
          .filter((d) => d !== ''),
        settingsPreset: presetValue as Record<string, unknown>,
        sortOrder: Math.max(0, Math.min(10_000, Number.parseInt(sortOrder, 10) || 0)),
        isActive: active,
        reason,
      });
      onDone(true);
    } catch (err) {
      setMsg(describePlatformError(err));
    }
  };

  return (
    <div className="card flex flex-col gap-3 p-4 ring-1 ring-indigo-200">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          {t('platform.types.key')}
          <input
            className={`${input} font-mono`}
            value={key}
            disabled={type !== null}
            onChange={(e) => setKey(e.target.value.trim().toLowerCase())}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('platform.types.sort')}
          <input
            className={input}
            inputMode="numeric"
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('platform.types.nameUz')}
          <input className={input} value={uz} onChange={(e) => setUz(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('platform.types.nameCyrl')}
          <input className={input} value={cyrl} onChange={(e) => setCyrl(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('platform.types.nameRu')}
          <input className={input} value={ru} onChange={(e) => setRu(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('platform.types.docs')}
          <input className={input} value={docs} onChange={(e) => setDocs(e.target.value)} />
        </label>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">{t('platform.types.modules')}</span>
        <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
          {catalog.map((m) => (
            <label key={m.key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={modules.includes(m.key)}
                onChange={() => toggle(m.key)}
              />
              {m.name['uz-Latn']}
            </label>
          ))}
        </div>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        {t('platform.types.preset')}
        <textarea
          className={`${input} min-h-20 font-mono`}
          value={preset}
          onChange={(e) => setPreset(e.target.value)}
        />
        <span className="text-xs text-slate-500">
          {t('platform.types.presetHint', { example: '{"booking.online_enabled": true}' })}
        </span>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        {t('platform.types.active')}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={uz.trim() === '' || modules.length === 0}
          onClick={() => void save()}
        >
          {t('platform.settings.save')}
        </button>
        <button type="button" className="btn btn-soft" onClick={() => onDone(false)}>
          {t('platform.settings.cancel')}
        </button>
        {msg && <span className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
};
