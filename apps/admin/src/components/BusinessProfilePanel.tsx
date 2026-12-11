import type { BusinessModule, BusinessTypeDto, LocalizedTextDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useEffect, useState } from 'react';
import { adminApi } from '../api-client.js';
import { useAuthStore } from '../state/auth.js';
import { useBusinessStore } from '../state/business.js';
import { useLocaleStore } from '../state/locale.js';
import { describeApiError } from '../utils/format.js';

/** A platform text in the cabinet's language, Uzbek (Latin) when that language is missing. */
export function localized(text: LocalizedTextDto, locale: string): string {
  if (locale === 'ru' && text.ru) return text.ru;
  if (locale === 'uz-Cyrl' && text['uz-Cyrl']) return text['uz-Cyrl'];
  return text['uz-Latn'];
}

/**
 * Stage 10: the organization's business type and modules, at the top of Settings. The types and
 * what each module is come from the platform (no release for a new type); the menu shows only the
 * sections the switched-on modules need. A new type fills the merchant settings it suggests,
 * never one the merchant has set itself.
 */
export const BusinessProfilePanel: React.FC<{ readonly onApplied?: () => void }> = ({
  onApplied,
}) => {
  const { types, catalog, profile, loaded, load, setProfile } = useBusinessStore();
  const locale = useLocaleStore((s) => s.locale);
  const isOwner = useAuthStore((s) => s.user?.role === 'owner');
  const [typeKey, setTypeKey] = useState<string>(profile?.businessTypeKey ?? '');
  const [modules, setModules] = useState<readonly BusinessModule[]>(profile?.modules ?? []);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);
  useEffect(() => {
    setTypeKey(profile?.businessTypeKey ?? '');
    setModules(profile?.modules ?? []);
  }, [profile]);

  if (!loaded || types.length === 0) return null;
  const type: BusinessTypeDto | undefined = types.find((x) => x.key === typeKey);
  const moduleName = (key: string) => {
    const info = catalog.find((c) => c.key === key);
    return info ? localized(info.name, locale) : key;
  };

  const pick = (key: string) => {
    setTypeKey(key);
    setMsg(null);
    // A newly picked type starts with all its modules; the merchant switches off what it lacks.
    if (key !== profile?.businessTypeKey) {
      setModules(types.find((x) => x.key === key)?.modules ?? []);
    } else {
      setModules(profile.modules);
    }
  };
  const toggle = (m: BusinessModule) =>
    setModules((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m]));

  const save = async () => {
    if (!type || modules.length === 0) return;
    setSaving(true);
    setMsg(null);
    try {
      const r = await adminApi.saveBusinessProfile({
        businessTypeKey: type.key,
        modules: [...modules],
      });
      setProfile(r.profile);
      const applied = r.appliedSettings ?? [];
      setMsg({
        ok: true,
        text:
          applied.length > 0
            ? t('admin.business.savedWithPreset', { count: String(applied.length) })
            : t('admin.business.saved'),
      });
      if (applied.length > 0) onApplied?.();
    } catch (err) {
      setMsg({ ok: false, text: describeApiError(err) });
    } finally {
      setSaving(false);
    }
  };

  const changed =
    typeKey !== (profile?.businessTypeKey ?? '') ||
    [...modules].sort().join() !== [...(profile?.modules ?? [])].sort().join();

  return (
    <section
      className="flex flex-col gap-3 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200"
      data-testid="business-profile"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900">{t('admin.business.title')}</h2>
          <p className="text-sm text-slate-500">{t('admin.business.subtitle')}</p>
        </div>
        {profile && (
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
            {t(`admin.business.status.${profile.status}`)}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('admin.business.type')}>
        {types.map((x) => (
          <button
            key={x.key}
            type="button"
            role="radio"
            aria-checked={x.key === typeKey}
            disabled={!isOwner}
            onClick={() => pick(x.key)}
            className={`rounded-xl px-3 py-2 text-sm font-semibold ring-1 transition ${
              x.key === typeKey
                ? 'bg-indigo-600 text-white ring-indigo-600'
                : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'
            }`}
          >
            {localized(x.name, locale)}
          </button>
        ))}
      </div>

      {type && (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-slate-600">{t('admin.business.modules')}</span>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {type.modules.map((m) => (
              <label key={m} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={modules.includes(m)}
                  disabled={!isOwner}
                  onChange={() => toggle(m)}
                />
                {moduleName(m)}
              </label>
            ))}
          </div>
          {type.requiredDocuments.length > 0 && (
            <p className="text-xs text-amber-700">
              {t('admin.business.documents', { list: type.requiredDocuments.join(', ') })}
            </p>
          )}
        </div>
      )}

      {isOwner ? (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!type || modules.length === 0 || !changed || saving}
            onClick={() => void save()}
          >
            {t('admin.business.save')}
          </button>
          {msg && (
            <span className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>
              {msg.text}
            </span>
          )}
        </div>
      ) : (
        <p className="text-xs text-slate-500">{t('admin.business.ownerOnly')}</p>
      )}
      <p className="text-xs text-slate-500">{t('admin.business.hint')}</p>
    </section>
  );
};
