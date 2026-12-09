import React, { useCallback, useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import {
  type PlatformAuditEntry,
  type PlatformOrganization,
  type PlatformOrganizationDetail,
  type PlatformUser,
  platformApi,
} from './api.js';
import { StatusBadge, can, describePlatformError, formatMs, label } from './shared.js';

const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';
const NOTE_ACTION = 'support.note';

/** One client's card: who they are, how they are doing, and every contact written down so far. */
const SupportCard: React.FC<{
  readonly organizationId: string;
  readonly onOpenOrganization: (id: string) => void;
}> = ({ organizationId, onOpenOrganization }) => {
  const [detail, setDetail] = useState<PlatformOrganizationDetail | null>(null);
  const [notes, setNotes] = useState<PlatformAuditEntry[]>([]);
  const [contact, setContact] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [org, audit] = await Promise.all([
        platformApi.getOrganization(organizationId),
        platformApi.listAudit({ organizationId, action: NOTE_ACTION, limit: 50 }),
      ]);
      setDetail(org);
      setNotes(audit.entries);
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, [organizationId]);

  useEffect(() => {
    setDetail(null);
    void load();
  }, [load]);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const who = contact.trim();
      await platformApi.addSupportNote(organizationId, {
        text: text.trim(),
        ...(who ? { contact: who } : {}),
      });
      setText('');
      setContact('');
      await load();
    } catch (err) {
      setError(describePlatformError(err));
    } finally {
      setBusy(false);
    }
  };

  if (!detail) {
    return (
      <div className="card p-4 text-sm text-slate-400">{error ?? t('admin.checkingSession')}</div>
    );
  }
  const activeDevices = detail.devices.filter((d) => d.status === 'active').length;

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-bold text-slate-900">{detail.organization.name}</h2>
          <StatusBadge status={detail.organization.status === 'active' ? 'active' : 'blocked'} />
          <button
            type="button"
            className="btn btn-outline ml-auto"
            onClick={() => onOpenOrganization(organizationId)}
          >
            {t('platform.support.openOrg')}
          </button>
        </div>
        <p className="mt-2 text-sm text-slate-600">
          {t('platform.support.facts', {
            stores: detail.stores.length,
            devices: activeDevices,
            licence: label('platform.licence.state', detail.licence.state),
          })}
        </p>
        <div className="mt-3 divide-y divide-slate-100">
          {detail.users.map((u) => (
            <div key={u.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
              <span className="font-medium text-slate-900">{u.username}</span>
              <span className="flex-1 text-xs text-slate-500">
                {u.login ?? '—'} · {label('platform.role', u.role)}
              </span>
              <StatusBadge status={u.status} />
            </div>
          ))}
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <form
        onSubmit={(e) => void add(e)}
        className={can('support') ? 'card space-y-3 p-4' : 'hidden'}
      >
        <label className="block text-xs text-slate-600">
          {t('platform.support.contact')}
          <input
            className={`${input} mt-1`}
            maxLength={100}
            value={contact}
            onChange={(e) => setContact(e.target.value)}
          />
        </label>
        <label className="block text-xs text-slate-600">
          {t('platform.support.text')}
          <textarea
            className={`${input} mt-1`}
            rows={3}
            required
            minLength={3}
            maxLength={1000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {t('platform.support.add')}
        </button>
      </form>

      <section className="card">
        <div className="border-b border-slate-100 px-4 py-3">
          <h3 className="font-bold text-slate-900">{t('platform.support.notesTitle')}</h3>
          <p className="text-xs text-slate-500">{t('platform.support.notesHint')}</p>
        </div>
        {notes.length === 0 && (
          <p className="p-4 text-sm text-slate-400">{t('platform.support.noNotes')}</p>
        )}
        <div className="divide-y divide-slate-100">
          {notes.map((n) => (
            <div key={n.id} className="px-4 py-3 text-sm">
              <p className="text-xs text-slate-500">
                {formatMs(n.createdAtMs)} · {n.adminLogin}
                {n.details.contact ? ` · ${String(n.details.contact)}` : ''}
              </p>
              <p className="mt-1 whitespace-pre-wrap text-slate-900">
                {String(n.details.text ?? '')}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};

/**
 * The support desk (no telephony): find whoever is on the line by organization, name, phone or
 * login, see their state at a glance, and write the contact down.
 */
export const PlatformSupportView: React.FC<{
  readonly onOpenOrganization: (id: string) => void;
}> = ({ onOpenOrganization }) => {
  const [search, setSearch] = useState('');
  const [organizations, setOrganizations] = useState<PlatformOrganization[]>([]);
  const [users, setUsers] = useState<PlatformUser[]>([]);
  const [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const find = async (e: React.FormEvent) => {
    e.preventDefault();
    const term = search.trim();
    if (term === '') return;
    setError(null);
    try {
      const [orgs, people] = await Promise.all([
        platformApi.listOrganizations(term),
        platformApi.listUsers(term),
      ]);
      setOrganizations(orgs.organizations.slice(0, 10));
      setUsers(people.users.slice(0, 10));
      setSearched(true);
      const only = orgs.organizations.length === 1 && people.users.length === 0;
      if (only) setSelected(orgs.organizations[0]?.id ?? null);
    } catch (err) {
      setError(describePlatformError(err));
    }
  };

  const nothing = searched && organizations.length === 0 && users.length === 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">{t('platform.support.title')}</h1>
        <p className="page-subtitle">{t('platform.support.subtitle')}</p>
      </div>
      <form className="flex gap-2" onSubmit={(e) => void find(e)}>
        <input
          className={`${input} max-w-md`}
          aria-label={t('platform.support.searchHint')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button type="submit" className="btn btn-primary">
          {t('platform.search')}
        </button>
      </form>
      <p className="-mt-4 text-xs text-slate-500">{t('platform.support.searchHint')}</p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4">
          {!searched && <p className="text-sm text-slate-400">{t('platform.support.pick')}</p>}
          {nothing && <p className="text-sm text-slate-400">{t('platform.empty')}</p>}
          {organizations.length !== 0 && (
            <div className="card">
              <p className="border-b border-slate-100 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                {t('platform.support.organizations')}
              </p>
              {organizations.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className={`block w-full px-4 py-2 text-left text-sm hover:bg-slate-50 ${
                    selected === o.id ? 'bg-indigo-50' : ''
                  }`}
                  onClick={() => setSelected(o.id)}
                >
                  <span className="font-medium text-slate-900">{o.name}</span>
                </button>
              ))}
            </div>
          )}
          {users.length !== 0 && (
            <div className="card">
              <p className="border-b border-slate-100 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                {t('platform.support.people')}
              </p>
              {users.map((u) => (
                <button
                  key={`${u.organizationId ?? ''}:${u.id}`}
                  type="button"
                  className="block w-full px-4 py-2 text-left text-sm hover:bg-slate-50"
                  onClick={() => setSelected(u.organizationId ?? null)}
                >
                  <span className="block font-medium text-slate-900">{u.username}</span>
                  <span className="block text-xs text-slate-500">
                    {u.login ?? '—'} · {u.organizationName ?? ''}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="lg:col-span-2">
          {selected !== null && (
            <SupportCard organizationId={selected} onOpenOrganization={onOpenOrganization} />
          )}
        </div>
      </div>
    </div>
  );
};
