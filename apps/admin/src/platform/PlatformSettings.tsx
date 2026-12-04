import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { t } from '@mezon/i18n';
import { type PlatformSecretView, type PlatformSettingView, platformApi } from './api.js';
import { askReason, can, describePlatformError, formatMs } from './shared.js';

const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

type Kind = 'number' | 'boolean' | 'text' | 'json';

function kindOf(value: unknown): Kind {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') return 'text';
  return 'json';
}

function show(value: unknown): string {
  if (typeof value === 'boolean')
    return t(value ? 'platform.settings.on' : 'platform.settings.off');
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/** Text typed by the operator, turned into a value of the setting's kind; `undefined` when unreadable. */
function parse(kind: Kind, text: string): unknown {
  if (kind === 'text') return text;
  if (kind === 'boolean') return text === 'true';
  if (kind === 'number') {
    const n = Number(text.replace(',', '.'));
    return text.trim() !== '' && Number.isFinite(n) ? n : undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const SettingRow: React.FC<{
  readonly setting: PlatformSettingView;
  readonly onChanged: () => void;
  readonly onError: (message: string) => void;
}> = ({ setting, onChanged, onError }) => {
  const kind = kindOf(setting.defaultValue);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [urgent, setUrgent] = useState(false);
  const overridden = setting.source !== 'default';
  const notice = setting.minNoticeDays ?? 0;

  const begin = () => {
    setText(kind === 'json' ? JSON.stringify(setting.value, null, 2) : String(setting.value));
    setUrgent(false);
    setEditing(true);
  };

  const send = async (value: unknown, question: string) => {
    const reason = askReason(question);
    if (!reason) return;
    try {
      await platformApi.setSetting({ key: setting.key, value, reason, urgent });
      setEditing(false);
      onChanged();
    } catch (err) {
      onError(describePlatformError(err));
    }
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const value = parse(kind, text);
    if (value === undefined) {
      onError(t('platform.error.settingInvalid'));
      return;
    }
    void send(value, t('platform.settings.confirmChange', { title: setting.title }));
  };

  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-slate-900">{setting.title}</p>
          <p className="font-mono text-xs text-slate-400">{setting.key}</p>
        </div>
        <div className="text-right">
          <p className="break-all font-mono text-sm font-semibold text-slate-900">
            {show(setting.value)}
          </p>
          <p className="text-xs text-slate-500">
            {t(overridden ? 'platform.settings.changed' : 'platform.settings.default')}
          </p>
        </div>
        <div className={can('superadmin') ? 'flex gap-3 text-xs font-semibold' : 'hidden'}>
          <button type="button" className="text-indigo-700" onClick={begin}>
            {t('platform.settings.edit')}
          </button>
          {overridden && (
            <button
              type="button"
              className="text-red-600"
              onClick={() =>
                void send(
                  null,
                  t('platform.settings.confirmReset', {
                    title: setting.title,
                    value: show(setting.defaultValue),
                  }),
                )
              }
            >
              {t('platform.settings.reset')}
            </button>
          )}
        </div>
      </div>
      {setting.pending.map((p) => (
        <div
          key={p.id}
          className="mt-2 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span className="flex-1">
            {t('platform.settings.pending', {
              value: show(p.value),
              date: formatMs(p.effectiveFromMs),
              name: p.changedByName,
            })}
          </span>
          <button
            type="button"
            className={can('superadmin') ? 'font-semibold text-red-600' : 'hidden'}
            onClick={() => {
              const reason = askReason(t('platform.settings.confirmCancel'));
              if (!reason) return;
              platformApi
                .cancelPendingSetting(p.id, reason)
                .then(onChanged)
                .catch((err: unknown) => onError(describePlatformError(err)));
            }}
          >
            {t('platform.settings.cancelPending')}
          </button>
        </div>
      ))}
      {editing && (
        <form onSubmit={save} className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
          {kind === 'boolean' && (
            <select
              className={input}
              value={text}
              aria-label={setting.title}
              onChange={(e) => setText(e.target.value)}
            >
              <option value="true">{t('platform.settings.on')}</option>
              <option value="false">{t('platform.settings.off')}</option>
            </select>
          )}
          {kind === 'json' && (
            <textarea
              className={`${input} font-mono`}
              rows={6}
              value={text}
              aria-label={setting.title}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          {(kind === 'number' || kind === 'text') && (
            <input
              className={input}
              inputMode={kind === 'number' ? 'decimal' : 'text'}
              value={text}
              aria-label={setting.title}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          <p className="text-xs text-slate-500">
            {t('platform.settings.defaultIs', { value: show(setting.defaultValue) })}
          </p>
          {notice !== 0 && (
            <label className="flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={urgent}
                onChange={(e) => setUrgent(e.target.checked)}
              />
              <span>{t('platform.settings.notice', { days: notice })}</span>
            </label>
          )}
          <div className="flex gap-2">
            <button type="submit" className="btn btn-primary">
              {t('common.save')}
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

const SecretRow: React.FC<{
  readonly secret: PlatformSecretView;
  readonly onChanged: () => void;
  readonly onError: (message: string) => void;
}> = ({ secret, onChanged, onError }) => {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');

  const send = async (next: string | null, question: string) => {
    const reason = askReason(question);
    if (!reason) return;
    try {
      await platformApi.setSecret({ key: secret.key, value: next, reason });
      setValue('');
      setEditing(false);
      onChanged();
    } catch (err) {
      onError(describePlatformError(err));
    }
  };

  return (
    <div className="px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium text-slate-900">{secret.title}</p>
          <p className="font-mono text-xs text-slate-400">{secret.key}</p>
        </div>
        <div className="text-right text-xs">
          <p className={secret.isSet ? 'font-semibold text-emerald-700' : 'text-slate-500'}>
            {t(secret.isSet ? 'platform.settings.secretSet' : 'platform.settings.secretEmpty')}
          </p>
          {secret.updatedAtMs !== null && (
            <p className="text-slate-500">
              {formatMs(secret.updatedAtMs)} · {secret.changedByName}
            </p>
          )}
        </div>
        <div className={can('superadmin') ? 'flex gap-3 text-xs font-semibold' : 'hidden'}>
          <button type="button" className="text-indigo-700" onClick={() => setEditing(true)}>
            {t('platform.settings.secretReplace')}
          </button>
          {secret.isSet && (
            <button
              type="button"
              className="text-red-600"
              onClick={() =>
                void send(null, t('platform.settings.confirmSecretRemove', { title: secret.title }))
              }
            >
              {t('platform.settings.secretRemove')}
            </button>
          )}
        </div>
      </div>
      {editing && (
        <form
          className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send(value, t('platform.settings.confirmSecret', { title: secret.title }));
          }}
        >
          <input
            className={`${input} font-mono`}
            type="password"
            required
            autoComplete="off"
            value={value}
            aria-label={secret.title}
            onChange={(e) => setValue(e.target.value)}
          />
          <p className="text-xs text-slate-500">{t('platform.settings.secretHint')}</p>
          <div className="flex gap-2">
            <button type="submit" className="btn btn-primary">
              {t('common.save')}
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setEditing(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};

/**
 * Everything the platform lets an operator change without a release: limits, terms, switches and
 * provider credentials. The list comes from the server's registry, so a new setting appears here
 * by itself.
 */
export const PlatformSettingsView: React.FC = () => {
  const [settings, setSettings] = useState<PlatformSettingView[]>([]);
  const [secrets, setSecrets] = useState<PlatformSecretView[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await platformApi.getSettings();
      setSettings(res.settings);
      setSecrets(res.secrets.filter((s) => s.scope.kind === 'platform'));
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const term = search.trim().toLowerCase();
    const map = new Map<
      string,
      { settings: PlatformSettingView[]; secrets: PlatformSecretView[] }
    >();
    const slot = (group: string) => {
      const found = map.get(group) ?? { settings: [], secrets: [] };
      map.set(group, found);
      return found;
    };
    const matches = (s: { title: string; key: string; group: string }) =>
      term === '' || `${s.title} ${s.key} ${s.group}`.toLowerCase().includes(term);
    for (const s of settings.filter(matches)) slot(s.group).settings.push(s);
    for (const s of secrets.filter(matches)) slot(s.group).secrets.push(s);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [settings, secrets, search]);

  const changed = () => {
    setError(null);
    void load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">{t('platform.settings.title')}</h1>
        <p className="page-subtitle">{t('platform.settings.subtitle')}</p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <input
        className={`${input} max-w-sm`}
        aria-label={t('platform.search')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {groups.length === 0 && <p className="text-sm text-slate-400">{t('platform.empty')}</p>}
      {groups.map(([group, items]) => (
        <section key={group} className="card">
          <h2 className="border-b border-slate-100 px-4 py-3 font-bold text-slate-900">{group}</h2>
          <div className="divide-y divide-slate-100">
            {items.settings.map((s) => (
              <SettingRow key={s.key} setting={s} onChanged={changed} onError={setError} />
            ))}
            {items.secrets.map((s) => (
              <SecretRow key={s.key} secret={s} onChanged={changed} onError={setError} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};
