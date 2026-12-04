import type { BusinessModule, BusinessModuleInfoDto, BusinessTypeDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { type PlatformSetting, platformApi } from './api.js';
import { askReason, describePlatformError } from './shared.js';

const input = 'rounded-lg border border-slate-200 px-2 py-1.5 text-sm';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const isBooleanSchema = (schema: unknown): boolean =>
  typeof schema === 'object' &&
  schema !== null &&
  (schema as { type?: unknown }).type === 'boolean';

/**
 * Stage 10: every setting of the platform in the panel (before, only the server's command line
 * could change the platform-wide ones). Platform-wide by default; with an organization id the
 * page shows that organization's values and changes its own overrides. Each change needs a
 * reason and a fresh code, and is written to the journal.
 */
export const PlatformSettingsView: React.FC = () => {
  const [orgInput, setOrgInput] = useState('');
  const [orgId, setOrgId] = useState<string | null>(null);
  const [rows, setRows] = useState<readonly PlatformSetting[] | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await platformApi.getSettings(orgId ?? undefined)).settings);
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, [orgId]);
  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const map = new Map<string, PlatformSetting[]>();
    for (const r of rows ?? []) {
      if (q && !`${r.key} ${r.title} ${r.group}`.toLowerCase().includes(q)) continue;
      map.set(r.group, [...(map.get(r.group) ?? []), r]);
    }
    return [...map.entries()];
  }, [rows, search]);

  return (
    <div className="space-y-4" data-testid="platform-settings">
      <div className="card flex flex-wrap items-end gap-3 p-4">
        <label className="flex min-w-64 flex-1 flex-col gap-1 text-sm">
          {t('platform.settings.search')}
          <input className={input} value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className="flex min-w-72 flex-col gap-1 text-sm">
          {t('platform.settings.org')}
          <input
            className={`${input} font-mono`}
            value={orgInput}
            placeholder={t('platform.settings.orgPlaceholder')}
            onChange={(e) => setOrgInput(e.target.value.trim())}
          />
        </label>
        <button
          type="button"
          className="btn btn-outline"
          disabled={orgInput !== '' && !UUID.test(orgInput)}
          onClick={() => setOrgId(orgInput === '' ? null : orgInput.toLowerCase())}
        >
          {t('platform.settings.show')}
        </button>
      </div>
      <p className="text-sm text-slate-600">
        {orgId
          ? t('platform.settings.scopeOrg', { id: orgId })
          : t('platform.settings.scopePlatform')}
      </p>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {groups.map(([group, items]) => (
        <section key={group} className="card p-4">
          <h2 className="mb-2 text-base font-bold text-slate-900">{group}</h2>
          <div className="divide-y divide-slate-100">
            {items.map((s) => (
              <div key={s.key} className="flex flex-col gap-1 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-800">{s.title}</div>
                    <div className="font-mono text-xs text-slate-500">
                      {s.key}
                      {s.merchantEditable ? ` · ${t('platform.settings.merchant')}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <code className="rounded bg-slate-100 px-2 py-0.5">{showValue(s.value)}</code>
                    <span className="text-xs text-slate-500">
                      {t('platform.settings.source', { source: s.source })}
                    </span>
                    {s.editableHere && editing !== s.key && (
                      <button
                        type="button"
                        className="btn btn-soft"
                        onClick={() => setEditing(s.key)}
                      >
                        {t('platform.settings.edit')}
                      </button>
                    )}
                  </div>
                </div>
                {s.hint && <p className="text-xs text-slate-500">{s.hint}</p>}
                {editing === s.key && (
                  <SettingEditor
                    setting={s}
                    orgId={orgId}
                    onDone={(changed) => {
                      setEditing(null);
                      if (changed) void load();
                    }}
                  />
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};

const SettingEditor: React.FC<{
  readonly setting: PlatformSetting;
  readonly orgId: string | null;
  readonly onDone: (changed: boolean) => void;
}> = ({ setting, orgId, onDone }) => {
  const start = setting.ownValue ?? setting.value;
  const [text, setText] = useState(JSON.stringify(start, null, 1));
  const [bool, setBool] = useState(start === true);
  const [msg, setMsg] = useState<string | null>(null);
  const boolean = isBooleanSchema(setting.schema);

  const send = async (value: unknown) => {
    const reason = askReason(t('platform.settings.confirm', { key: setting.key }));
    if (reason === null) return;
    try {
      await platformApi.saveSetting(setting.key, {
        scope: orgId ? { kind: 'organization', id: orgId } : { kind: 'platform' },
        value,
        reason,
      });
      onDone(true);
    } catch (err) {
      setMsg(describePlatformError(err));
    }
  };

  const save = () => {
    if (boolean) {
      void send(bool);
      return;
    }
    const value = parseValue(text);
    if (value === undefined) {
      setMsg(t('platform.settings.badJson'));
      return;
    }
    void send(value);
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-slate-50 p-3">
      {boolean ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={bool} onChange={(e) => setBool(e.target.checked)} />
          {t('platform.settings.on')}
        </label>
      ) : (
        <textarea
          className={`${input} min-h-20 font-mono`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={setting.key}
        />
      )}
      <p className="text-xs text-slate-500">
        {t('platform.settings.default', { value: showValue(setting.defaultValue) })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" onClick={save}>
          {t('platform.settings.save')}
        </button>
        {setting.ownValue !== null && (
          <button type="button" className="btn btn-outline" onClick={() => void send(null)}>
            {t('platform.settings.reset')}
          </button>
        )}
        <button type="button" className="btn btn-soft" onClick={() => onDone(false)}>
          {t('platform.settings.cancel')}
        </button>
        {msg && <span className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
};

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
        <span className="text-xs text-slate-500">{t('platform.types.presetHint')}</span>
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
