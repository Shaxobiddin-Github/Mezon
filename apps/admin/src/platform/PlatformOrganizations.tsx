import React, { useCallback, useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import { formatSom } from '../utils/format.js';
import {
  type PlatformOrganization,
  type PlatformOrganizationDetail,
  type PlatformTotals,
  encodeCabinetEnterHash,
  platformApi,
} from './api.js';
import { PlatformAuditView } from './PlatformLists.js';
import {
  OneTimeSecret,
  StatusBadge,
  askReason,
  can,
  describePlatformError,
  formatMs,
  label,
} from './shared.js';

interface Secret {
  readonly title: string;
  readonly login: string | null;
  readonly secret: string;
}

const input = 'mt-1 block w-full rounded border border-slate-300 px-2 py-1.5 text-sm';

const CreateOrganizationForm: React.FC<{
  readonly onCreated: (secret: Secret) => void;
  readonly onError: (message: string) => void;
}> = ({ onCreated, onError }) => {
  const [name, setName] = useState('');
  const [storeName, setStoreName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerLogin, setOwnerLogin] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await platformApi.createOrganization({
        name: name.trim(),
        storeName: storeName.trim(),
        storeCode: 'main',
        ownerName: ownerName.trim(),
        ownerLogin: ownerLogin.trim(),
      });
      onCreated({
        title: t('platform.org.created', { name: res.organization.name }),
        login: res.owner.login,
        secret: res.owner.temporaryPassword,
      });
      setName('');
      setStoreName('');
      setOwnerName('');
      setOwnerLogin('');
    } catch (err) {
      onError(describePlatformError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="card grid gap-3 p-4 sm:grid-cols-2">
      <p className="font-semibold text-slate-900 sm:col-span-2">{t('platform.org.createTitle')}</p>
      <label className="text-xs text-slate-600">
        {t('platform.org.name')}
        <input
          className={input}
          required
          minLength={2}
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="text-xs text-slate-600">
        {t('platform.org.firstStore')}
        <input
          className={input}
          required
          maxLength={120}
          value={storeName}
          onChange={(e) => setStoreName(e.target.value)}
        />
      </label>
      <label className="text-xs text-slate-600">
        {t('platform.org.ownerName')}
        <input
          className={input}
          required
          minLength={2}
          maxLength={80}
          value={ownerName}
          onChange={(e) => setOwnerName(e.target.value)}
        />
      </label>
      <label className="text-xs text-slate-600">
        {t('platform.org.ownerLogin')}
        <input
          className={input}
          required
          minLength={3}
          maxLength={200}
          value={ownerLogin}
          onChange={(e) => setOwnerLogin(e.target.value)}
        />
      </label>
      <div className="sm:col-span-2">
        <button type="submit" disabled={busy} className="btn btn-primary">
          {t('platform.org.create')}
        </button>
        <span className="ml-3 text-xs text-slate-500">{t('platform.org.createHelp')}</span>
      </div>
    </form>
  );
};

const OrganizationDetail: React.FC<{
  readonly id: string;
  readonly onBack: () => void;
}> = ({ id, onBack }) => {
  const [data, setData] = useState<PlatformOrganizationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [licenceText, setLicenceText] = useState('');
  const [period, setPeriod] = useState(() => new Date().toISOString().slice(0, 7));
  const [journalKey, setJournalKey] = useState(0);

  const load = useCallback(async () => {
    try {
      setData(await platformApi.getOrganization(id));
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Runs one change, then reloads the card and the journal below it. */
  const run = async (action: () => unknown) => {
    setError(null);
    try {
      await action();
      await load();
      setJournalKey((k) => k + 1);
    } catch (err) {
      setError(describePlatformError(err));
    }
  };

  if (!data) {
    return <p className="text-sm text-slate-500">{error ?? t('common.loading')}</p>;
  }
  const org = data.organization;
  const blocked = org.status !== 'active';

  const toggleOrg = () => {
    const reason = askReason(
      t(blocked ? 'platform.org.confirmUnblock' : 'platform.org.confirmBlock', { name: org.name }),
    );
    if (reason) void run(() => platformApi.setOrganizationBlocked(org.id, !blocked, reason));
  };

  const enter = () => {
    const reason = askReason(t('platform.org.confirmEnter', { name: org.name }));
    if (!reason) return;
    void run(async () => {
      const res = await platformApi.enterOrganization(org.id, reason);
      window.open(`/${encodeCabinetEnterHash(res)}`, '_blank', 'noopener');
    });
  };

  const importLicence = () => {
    let envelope: unknown;
    try {
      envelope = JSON.parse(licenceText);
    } catch {
      setError(t('platform.error.licenceInvalid'));
      return;
    }
    void run(async () => {
      await platformApi.importLicence(org.id, envelope);
      setLicenceText('');
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-outline" onClick={onBack}>
          {t('platform.back')}
        </button>
        <h1 className="page-title">{org.name}</h1>
        <StatusBadge status={blocked ? 'blocked' : 'active'} />
        {can('superadmin') && (
          <div className="ml-auto flex gap-2">
            <button type="button" className="btn btn-primary" onClick={enter}>
              {t('platform.org.enter')}
            </button>
            <button type="button" className="btn btn-outline" onClick={toggleOrg}>
              {t(blocked ? 'platform.org.unblock' : 'platform.org.block')}
            </button>
          </div>
        )}
      </div>
      <p className="text-xs text-slate-500">
        {t('platform.org.meta', { id: org.id, created: formatMs(org.createdAtMs) })}
      </p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {secret && <OneTimeSecret {...secret} onClose={() => setSecret(null)} />}

      <section className="card divide-y divide-slate-100">
        <h2 className="px-4 py-3 font-semibold text-slate-900">{t('platform.org.users')}</h2>
        {data.users.map((u) => (
          <div key={u.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-slate-900">{u.username}</p>
              <p className="text-xs text-slate-500">
                {u.login ?? '—'} · {label('platform.role', u.role)}
              </p>
              <p className="text-xs text-slate-500">
                {u.activeSessions === 0
                  ? t('platform.user.noSessions')
                  : t('platform.user.sessions', {
                      count: u.activeSessions,
                      time: formatMs(u.lastSessionAtMs),
                    })}
              </p>
            </div>
            <StatusBadge status={u.status} />
            {can('support') && (
              <>
                {u.activeSessions !== 0 && (
                  <button
                    type="button"
                    className="text-xs font-semibold text-indigo-700"
                    onClick={() => {
                      const reason = askReason(
                        t('platform.user.confirmSessions', { name: u.username }),
                      );
                      if (reason)
                        void run(() => platformApi.revokeUserSessions(org.id, u.id, reason));
                    }}
                  >
                    {t('platform.user.endSessions')}
                  </button>
                )}
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-700"
                  onClick={() => {
                    const reason = askReason(t('platform.user.confirmReset', { name: u.username }));
                    if (!reason) return;
                    void run(async () => {
                      const res = await platformApi.resetUserPassword(org.id, u.id, reason);
                      setSecret({
                        title: t('platform.user.resetDone', { name: u.username }),
                        login: u.login,
                        secret: res.temporaryPassword,
                      });
                    });
                  }}
                >
                  {t('platform.user.reset')}
                </button>
                <button
                  type="button"
                  className="text-xs font-semibold text-red-600"
                  onClick={() => {
                    const block = u.status === 'active';
                    const reason = askReason(
                      t(block ? 'platform.user.confirmBlock' : 'platform.user.confirmUnblock', {
                        name: u.username,
                      }),
                    );
                    if (reason)
                      void run(() => platformApi.setUserBlocked(org.id, u.id, block, reason));
                  }}
                >
                  {t(u.status === 'active' ? 'platform.block' : 'platform.unblock')}
                </button>
              </>
            )}
          </div>
        ))}
      </section>

      <section className="card divide-y divide-slate-100">
        <h2 className="px-4 py-3 font-semibold text-slate-900">
          {t('platform.org.storesAndDevices')}
        </h2>
        {data.stores.map((s) => (
          <div key={s.id} className="px-4 py-3 text-sm text-slate-700">
            {s.name} · {s.code}
          </div>
        ))}
        {data.devices.length === 0 && (
          <p className="px-4 py-3 text-sm text-slate-400">{t('platform.org.noDevices')}</p>
        )}
        {data.devices.map((d) => (
          <div key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-slate-900">{d.name}</p>
              <p className="text-xs text-slate-500">
                {d.platform} · {d.appVersion} ·{' '}
                {t('platform.device.lastSeen', { when: formatMs(d.lastSeenAtMs) })}
              </p>
            </div>
            <StatusBadge status={d.status} />
            {d.status !== 'revoked' && can('support') && (
              <button
                type="button"
                className="text-xs font-semibold text-red-600"
                onClick={() => {
                  const block = d.status === 'active';
                  const reason = askReason(
                    t(block ? 'platform.device.confirmBlock' : 'platform.device.confirmUnblock', {
                      name: d.name,
                    }),
                  );
                  if (reason) {
                    void run(() => platformApi.setDeviceBlocked(org.id, d.id, block, reason));
                  }
                }}
              >
                {t(d.status === 'active' ? 'platform.block' : 'platform.unblock')}
              </button>
            )}
          </div>
        ))}
      </section>

      <section className="card space-y-3 p-4">
        <h2 className="font-semibold text-slate-900">{t('platform.licence.title')}</h2>
        <p className="text-sm text-slate-700">
          {t('platform.licence.summary', {
            state: label('platform.licence.state', data.licence.state),
            plan: data.licence.plan ?? '—',
            until: formatMs(data.licence.endsAtMs),
            stores: data.licence.usage.stores,
            devices: data.licence.usage.devices,
          })}
        </p>
        {data.licence.invalidLicence && (
          <p className="text-sm text-red-600">{t('platform.licence.invalid')}</p>
        )}
        {can('superadmin') && (
          <>
            <label className="block text-xs text-slate-600">
              {t('platform.licence.paste')}
              <textarea
                className={`${input} h-24 font-mono text-xs`}
                value={licenceText}
                onChange={(e) => setLicenceText(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn btn-soft"
              disabled={licenceText.trim() === ''}
              onClick={importLicence}
            >
              {t('platform.licence.import')}
            </button>

            <div className="flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
              <label className="text-xs text-slate-600">
                {t('platform.invoice.period')}
                <input
                  className={`${input} w-32`}
                  pattern="[0-9]{4}-(0[1-9]|1[0-2])"
                  value={period}
                  onChange={(e) => setPeriod(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => void run(() => platformApi.issueInvoice(org.id, period))}
              >
                {t('platform.invoice.issue')}
              </button>
            </div>
          </>
        )}
        {data.invoices.map((i) => (
          <div key={i.period} className="flex flex-wrap items-center gap-3 text-sm text-slate-700">
            <span className="font-mono">{i.period}</span>
            <span>{i.plan}</span>
            <span>{formatSom(i.amountTiyin)}</span>
            <span className="text-xs text-slate-500">
              {label('platform.invoice.status', i.status)}
            </span>
            {i.status === 'issued' && can('superadmin') && (
              <button
                type="button"
                className="text-xs font-semibold text-indigo-700"
                onClick={() => void run(() => platformApi.markInvoicePaid(org.id, i.period))}
              >
                {t('platform.invoice.markPaid')}
              </button>
            )}
          </div>
        ))}
      </section>

      <PlatformAuditView key={journalKey} organizationId={org.id} />
    </div>
  );
};

/** Every organization on the platform, with search; a row opens the organization's card. */
export const PlatformOrganizationsView: React.FC<{
  /** Opens this organization's page at once (a link from the home screen). */
  readonly openId?: string | null;
}> = ({ openId = null }) => {
  const [rows, setRows] = useState<PlatformOrganization[]>([]);
  const [totals, setTotals] = useState<PlatformTotals | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(openId);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const load = useCallback(async (term: string) => {
    setError(null);
    try {
      const [list, overview] = await Promise.all([
        platformApi.listOrganizations(term),
        platformApi.getOverview(),
      ]);
      setRows(list.organizations);
      setTotals(overview.totals);
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, []);

  useEffect(() => {
    if (selected === null) void load('');
  }, [load, selected]);

  if (selected !== null) {
    return <OrganizationDetail id={selected} onBack={() => setSelected(null)} />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{t('platform.org.title')}</h1>
          {totals && (
            <p className="page-subtitle">
              {t('platform.org.totals', {
                organizations: totals.organizations,
                blocked: totals.blockedOrganizations,
                stores: totals.stores,
                devices: totals.activeDevices,
              })}
            </p>
          )}
        </div>
        {can('superadmin') && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowCreate((v) => !v)}
          >
            {t('platform.org.createTitle')}
          </button>
        )}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {secret && <OneTimeSecret {...secret} onClose={() => setSecret(null)} />}
      {showCreate && (
        <CreateOrganizationForm
          onError={setError}
          onCreated={(s) => {
            setSecret(s);
            setShowCreate(false);
            void load(search);
          }}
        />
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load(search);
        }}
      >
        <input
          className="w-full max-w-sm rounded-lg border border-slate-300 px-3 py-2 text-sm"
          aria-label={t('platform.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button type="submit" className="btn btn-outline">
          {t('platform.search')}
        </button>
      </form>
      <div className="card overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th className="px-4 py-2">{t('platform.org.name')}</th>
              <th className="px-4 py-2">{t('platform.col.status')}</th>
              <th className="px-4 py-2">{t('platform.col.stores')}</th>
              <th className="px-4 py-2">{t('platform.col.devices')}</th>
              <th className="px-4 py-2">{t('platform.col.plan')}</th>
              <th className="px-4 py-2">{t('platform.col.lastSeen')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.id} className="cursor-pointer" onClick={() => setSelected(o.id)}>
                <td className="px-4 py-2 font-medium text-slate-900">{o.name}</td>
                <td className="px-4 py-2">
                  <StatusBadge status={o.status === 'active' ? 'active' : 'blocked'} />
                </td>
                <td className="px-4 py-2">{o.stores}</td>
                <td className="px-4 py-2">{o.activeDevices}</td>
                <td className="px-4 py-2">{o.licencePlan ?? '—'}</td>
                <td className="px-4 py-2">{formatMs(o.lastDeviceSeenAtMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-4 text-sm text-slate-400">{t('platform.empty')}</p>}
      </div>
    </div>
  );
};
