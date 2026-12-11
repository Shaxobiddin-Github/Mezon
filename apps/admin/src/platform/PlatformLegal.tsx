import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getLocale, t } from '@mezon/i18n';
import { type PlatformLegalText, type PlatformLegalVersion, platformApi } from './api.js';
import { askReason, describePlatformError, formatMs, label } from './shared.js';

const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';
const KIND = /^[a-z][a-z0-9_]{1,39}$/;

function pick(text: PlatformLegalText): string {
  return text[getLocale()] ?? text['uz-Latn'] ?? Object.values(text)[0] ?? '';
}

const STATUS_STYLE: Readonly<Record<string, string>> = {
  draft: 'bg-amber-50 text-amber-800',
  published: 'bg-emerald-50 text-emerald-700',
  withdrawn: 'bg-slate-100 text-slate-500',
};

interface DraftForm {
  readonly kind: string;
  readonly titleUz: string;
  readonly titleRu: string;
  readonly bodyUz: string;
  readonly bodyRu: string;
  readonly summaryUz: string;
  readonly requiresReconsent: boolean;
}

const EMPTY_FORM: DraftForm = {
  kind: '',
  titleUz: '',
  titleRu: '',
  bodyUz: '',
  bodyRu: '',
  summaryUz: '',
  requiresReconsent: true,
};

/** The draft of a document: its title and Markdown text in Uzbek (required) and Russian. */
const DraftEditor: React.FC<{
  readonly initial: DraftForm;
  readonly kindLocked: boolean;
  readonly onSaved: () => void;
  readonly onCancel: () => void;
  readonly onError: (message: string) => void;
}> = ({ initial, kindLocked, onSaved, onCancel, onError }) => {
  const [form, setForm] = useState<DraftForm>(initial);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof DraftForm>(key: K, value: DraftForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const kind = form.kind.trim();
    if (!KIND.test(kind)) {
      onError(t('platform.legal.kindInvalid'));
      return;
    }
    const reason = askReason(t('platform.legal.confirmDraft', { kind }));
    if (!reason) return;
    const both = (uz: string, ru: string): PlatformLegalText => ({
      'uz-Latn': uz.trim(),
      ...(ru.trim() !== '' ? { ru: ru.trim() } : {}),
    });
    setBusy(true);
    try {
      await platformApi.saveLegalDraft(
        {
          kind,
          title: both(form.titleUz, form.titleRu),
          body: both(form.bodyUz, form.bodyRu),
          ...(form.summaryUz.trim() !== ''
            ? { changeSummary: { 'uz-Latn': form.summaryUz.trim() } }
            : {}),
          requiresReconsent: form.requiresReconsent,
        },
        reason,
      );
      onSaved();
    } catch (err) {
      onError(describePlatformError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-3 rounded-lg bg-slate-50 p-4">
      {!kindLocked && (
        <label className="block text-xs text-slate-600">
          {t('platform.legal.kind')}
          <input
            className={`${input} font-mono`}
            required
            value={form.kind}
            onChange={(e) => set('kind', e.target.value)}
          />
          <span className="mt-1 block text-slate-500">
            {t('platform.legal.kindHint', { examples: 'public_offer, privacy_policy' })}
          </span>
        </label>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block text-xs text-slate-600">
          {t('platform.legal.titleUz')}
          <input
            className={input}
            required
            maxLength={300}
            value={form.titleUz}
            onChange={(e) => set('titleUz', e.target.value)}
          />
        </label>
        <label className="block text-xs text-slate-600">
          {t('platform.legal.titleRu')}
          <input
            className={input}
            maxLength={300}
            value={form.titleRu}
            onChange={(e) => set('titleRu', e.target.value)}
          />
        </label>
        <label className="block text-xs text-slate-600">
          {t('platform.legal.bodyUz')}
          <textarea
            className={`${input} font-mono`}
            rows={14}
            required
            value={form.bodyUz}
            onChange={(e) => set('bodyUz', e.target.value)}
          />
        </label>
        <label className="block text-xs text-slate-600">
          {t('platform.legal.bodyRu')}
          <textarea
            className={`${input} font-mono`}
            rows={14}
            value={form.bodyRu}
            onChange={(e) => set('bodyRu', e.target.value)}
          />
        </label>
      </div>
      <label className="block text-xs text-slate-600">
        {t('platform.legal.summary')}
        <input
          className={input}
          maxLength={2000}
          value={form.summaryUz}
          onChange={(e) => set('summaryUz', e.target.value)}
        />
      </label>
      <label className="flex items-start gap-2 text-xs text-slate-600">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={form.requiresReconsent}
          onChange={(e) => set('requiresReconsent', e.target.checked)}
        />
        <span>{t('platform.legal.reconsent')}</span>
      </label>
      <p className="text-xs text-slate-500">{t('platform.legal.draftHint')}</p>
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {t('platform.legal.saveDraft')}
        </button>
        <button type="button" className="btn btn-outline" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
};

/** One document: every version it has had, and what can be done with the newest one. */
const DocumentCard: React.FC<{
  readonly kind: string;
  readonly versions: readonly PlatformLegalVersion[];
  readonly onChanged: () => void;
  readonly onError: (message: string) => void;
}> = ({ kind, versions, onChanged, onError }) => {
  const [editing, setEditing] = useState<DraftForm | null>(null);
  const [reading, setReading] = useState<{ id: string; title: string; body: string } | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [from, setFrom] = useState('');
  const [urgent, setUrgent] = useState(false);
  const draft = versions.find((v) => v.status === 'draft');
  const newest = versions[0];

  const read = async (v: PlatformLegalVersion) => {
    if (reading?.id === v.id) {
      setReading(null);
      return;
    }
    try {
      const full = await platformApi.getLegalVersion(v.id);
      setReading({ id: v.id, title: pick(full.title), body: pick(full.body) });
    } catch (err) {
      onError(describePlatformError(err));
    }
  };

  /** Opens the editor on the draft's text or, when there is none, on the newest version's. */
  const edit = async () => {
    const source = draft ?? newest;
    if (!source) return;
    try {
      const full = await platformApi.getLegalVersion(source.id);
      setEditing({
        kind,
        titleUz: full.title['uz-Latn'] ?? '',
        titleRu: full.title.ru ?? '',
        bodyUz: full.body['uz-Latn'] ?? '',
        bodyRu: full.body.ru ?? '',
        summaryUz: draft ? (full.changeSummary['uz-Latn'] ?? '') : '',
        requiresReconsent: draft ? full.requiresReconsent : true,
      });
    } catch (err) {
      onError(describePlatformError(err));
    }
  };

  const publish = async (e: React.FormEvent) => {
    e.preventDefault();
    const reason = askReason(t('platform.legal.confirmPublish', { kind }));
    if (!reason) return;
    try {
      await platformApi.publishLegal({
        kind,
        urgent,
        reason,
        ...(from !== '' ? { effectiveFromMs: new Date(from).getTime() } : {}),
      });
      setPublishing(false);
      onChanged();
    } catch (err) {
      onError(describePlatformError(err));
    }
  };

  const withdraw = (v: PlatformLegalVersion) => {
    const reason = askReason(t('platform.legal.confirmWithdraw', { kind, version: v.version }));
    if (!reason) return;
    platformApi
      .withdrawLegal(v.id, reason)
      .then(onChanged)
      .catch((err: unknown) => onError(describePlatformError(err)));
  };

  return (
    <section className="card">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-bold text-slate-900">{newest ? pick(newest.title) : kind}</h2>
          <p className="font-mono text-xs text-slate-400">{kind}</p>
        </div>
        <button type="button" className="btn btn-outline" onClick={() => void edit()}>
          {t(draft ? 'platform.legal.editDraft' : 'platform.legal.newVersion')}
        </button>
        {draft && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setPublishing((v) => !v)}
          >
            {t('platform.legal.publish')}
          </button>
        )}
      </div>
      {publishing && draft && (
        <form onSubmit={(e) => void publish(e)} className="space-y-3 border-b border-slate-100 p-4">
          <label className="block max-w-xs text-xs text-slate-600">
            {t('platform.legal.effectiveFrom')}
            <input
              className={input}
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <span className="mt-1 block text-slate-500">
              {t('platform.legal.effectiveFromHint')}
            </span>
          </label>
          <label className="flex items-start gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={urgent}
              onChange={(e) => setUrgent(e.target.checked)}
            />
            <span>{t('platform.legal.urgent')}</span>
          </label>
          <p className="text-xs font-semibold text-amber-800">{t('platform.legal.publishHint')}</p>
          <button type="submit" className="btn btn-primary">
            {t('platform.legal.publishVersion', { version: draft.version })}
          </button>
        </form>
      )}
      {editing && (
        <div className="border-b border-slate-100 p-4">
          <DraftEditor
            initial={editing}
            kindLocked
            onSaved={() => {
              setEditing(null);
              onChanged();
            }}
            onCancel={() => setEditing(null)}
            onError={onError}
          />
        </div>
      )}
      <div className="divide-y divide-slate-100">
        {versions.map((v) => (
          <div key={v.id} className="px-4 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold text-slate-900">
                {t('platform.legal.version', { version: v.version })}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                  STATUS_STYLE[v.status] ?? STATUS_STYLE.withdrawn
                }`}
              >
                {label('platform.legal.status', v.status)}
              </span>
              <span className="min-w-0 flex-1 text-xs text-slate-500">
                {v.status === 'draft' &&
                  t('platform.legal.draftBy', {
                    name: v.createdByName,
                    date: formatMs(v.createdAtMs),
                  })}
                {v.status !== 'draft' &&
                  t('platform.legal.publishedBy', {
                    name: v.publishedByName ?? '—',
                    date: formatMs(v.effectiveFromMs),
                  })}
                {v.withdrawnAtMs !== null &&
                  ` · ${t('platform.legal.withdrawnAt', { date: formatMs(v.withdrawnAtMs) })}`}
                {!v.requiresReconsent && ` · ${t('platform.legal.noReconsent')}`}
              </span>
              <button
                type="button"
                className="text-xs font-semibold text-indigo-700"
                onClick={() => void read(v)}
              >
                {t(reading?.id === v.id ? 'platform.legal.hideText' : 'platform.legal.showText')}
              </button>
              {v.status === 'published' && (
                <button
                  type="button"
                  className="text-xs font-semibold text-red-600"
                  onClick={() => withdraw(v)}
                >
                  {t('platform.legal.withdraw')}
                </button>
              )}
            </div>
            {pick(v.changeSummary) !== '' && (
              <p className="mt-1 text-xs text-slate-600">{pick(v.changeSummary)}</p>
            )}
            {reading?.id === v.id && (
              <div className="mt-2 rounded-lg bg-slate-50 p-3">
                <p className="font-semibold text-slate-900">{reading.title}</p>
                <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap font-sans text-xs text-slate-700">
                  {reading.body}
                </pre>
                <p className="mt-2 break-all font-mono text-[10px] text-slate-400">
                  {v.contentHash}
                </p>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
};

/**
 * Legal documents (public offer, privacy policy, ...): every version, who published it and when
 * it came into force. A draft can be rewritten freely; a published version never changes, a
 * correction is a new version.
 */
export const PlatformLegalView: React.FC = () => {
  const [versions, setVersions] = useState<PlatformLegalVersion[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await platformApi.getLegal();
      setVersions(res.versions);
      setEnabled(res.enabled);
      setLoaded(true);
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const documents = useMemo(() => {
    const map = new Map<string, PlatformLegalVersion[]>();
    for (const v of versions) map.set(v.kind, [...(map.get(v.kind) ?? []), v]);
    for (const list of map.values()) list.sort((a, b) => b.version - a.version);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [versions]);

  const changed = () => {
    setError(null);
    void load();
  };

  const seed = () => {
    const reason = askReason(t('platform.legal.confirmSeed'));
    if (!reason) return;
    platformApi
      .seedLegal(reason)
      .then(changed)
      .catch((err: unknown) => setError(describePlatformError(err)));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{t('platform.legal.title')}</h1>
          <p className="page-subtitle">{t('platform.legal.subtitle')}</p>
        </div>
        <div className="flex gap-2">
          {loaded && documents.length === 0 && (
            <button type="button" className="btn btn-outline" onClick={seed}>
              {t('platform.legal.seed')}
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={() => setCreating((v) => !v)}>
            {t('platform.legal.newDocument')}
          </button>
        </div>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {loaded && (
        <p
          className={`rounded-lg px-4 py-3 text-sm ${
            enabled ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'
          }`}
        >
          {enabled
            ? t('platform.legal.enabled')
            : t('platform.legal.disabled', { key: 'legal.consent.enabled' })}
        </p>
      )}
      {creating && (
        <DraftEditor
          initial={EMPTY_FORM}
          kindLocked={false}
          onSaved={() => {
            setCreating(false);
            changed();
          }}
          onCancel={() => setCreating(false)}
          onError={setError}
        />
      )}
      {loaded && documents.length === 0 && !creating && (
        <p className="text-sm text-slate-400">{t('platform.legal.empty')}</p>
      )}
      {documents.map(([kind, list]) => (
        <DocumentCard
          key={kind}
          kind={kind}
          versions={list}
          onChanged={changed}
          onError={setError}
        />
      ))}
    </div>
  );
};
