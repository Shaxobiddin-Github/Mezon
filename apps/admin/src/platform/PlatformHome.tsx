import React, { useCallback, useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import {
  type PlatformAttention,
  type PlatformAuditEntry,
  type PlatformHealth,
  type PlatformTotals,
  platformApi,
} from './api.js';
import { describePlatformError, formatMs, label } from './shared.js';

const Tile: React.FC<{
  readonly title: string;
  readonly value: number;
  readonly hint?: string;
  readonly warn?: boolean;
}> = ({ title, value, hint, warn }) => (
  <div className={`card p-4 ${warn && value !== 0 ? 'border-amber-300 bg-amber-50' : ''}`}>
    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
    <p className="mt-1 text-3xl font-bold text-slate-900">{value}</p>
    {hint !== undefined && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
  </div>
);

const Section: React.FC<{
  readonly title: string;
  readonly hint: string;
  readonly empty: boolean;
  readonly children: React.ReactNode;
}> = ({ title, hint, empty, children }) => (
  <section className="card">
    <div className="border-b border-slate-100 px-4 py-3">
      <h2 className="font-bold text-slate-900">{title}</h2>
      <p className="text-xs text-slate-500">{hint}</p>
    </div>
    {empty && <p className="p-4 text-sm text-emerald-700">{t('platform.home.allGood')}</p>}
    {!empty && <div className="divide-y divide-slate-100">{children}</div>}
  </section>
);

const Fact: React.FC<{ readonly title: string; readonly value: string }> = ({ title, value }) => (
  <div className="px-4 py-3">
    <p className="text-xs text-slate-500">{title}</p>
    <p className="font-semibold text-slate-900">{value}</p>
  </div>
);

function duration(sec: number): string {
  const days = Math.floor(sec / 86_400);
  const hours = Math.floor((sec % 86_400) / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  if (days !== 0) return t('platform.health.days', { days, hours });
  if (hours !== 0) return t('platform.health.hours', { hours, minutes });
  return t('platform.health.minutes', { minutes });
}

function megabytes(bytes: number): string {
  const mb = bytes / 1_048_576;
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** The service itself: this API process and the database. Warnings come from the server. */
const HealthCard: React.FC<{ readonly health: PlatformHealth }> = ({ health }) => {
  const db = health.database;
  const bad = health.warnings.filter((w) => w !== 'api_restarted');
  return (
    <section className={`card ${bad.length !== 0 ? 'border-red-300' : ''}`}>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
        <h2 className="flex-1 font-bold text-slate-900">{t('platform.health.title')}</h2>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
            bad.length !== 0 ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'
          }`}
        >
          {t(bad.length !== 0 ? 'platform.health.attention' : 'platform.health.ok')}
        </span>
      </div>
      {health.warnings.length !== 0 && (
        <ul className="space-y-1 border-b border-slate-100 px-4 py-3 text-sm">
          {health.warnings.map((w) => (
            <li key={w} className={w === 'api_restarted' ? 'text-amber-700' : 'text-red-700'}>
              {label('platform.health.warning', w)}
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-2 divide-slate-100 md:grid-cols-5">
        <Fact title={t('platform.health.uptime')} value={duration(health.api.uptimeSec)} />
        <Fact title={t('platform.health.memory')} value={`${health.api.memoryMb} MB`} />
        <Fact
          title={t('platform.health.dbLatency')}
          value={db.ok && db.latencyMs !== undefined ? `${db.latencyMs} ms` : '—'}
        />
        <Fact
          title={t('platform.health.dbSize')}
          value={typeof db.sizeBytes === 'number' ? megabytes(db.sizeBytes) : '—'}
        />
        <Fact
          title={t('platform.health.dbConnections')}
          value={
            typeof db.connections === 'number' && typeof db.maxConnections === 'number'
              ? `${db.connections} / ${db.maxConnections}`
              : '—'
          }
        />
      </div>
    </section>
  );
};

/**
 * The panel's first screen: the platform in numbers and what needs an operator's eye right now
 * (registers that went silent, licences about to end, refused staff sign-ins, the latest actions).
 */
export const PlatformHomeView: React.FC<{
  readonly onOpenOrganization: (id: string) => void;
}> = ({ onOpenOrganization }) => {
  const [totals, setTotals] = useState<PlatformTotals | null>(null);
  const [attention, setAttention] = useState<PlatformAttention | null>(null);
  const [recent, setRecent] = useState<PlatformAuditEntry[]>([]);
  const [health, setHealth] = useState<PlatformHealth | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [overview, audit] = await Promise.all([
        platformApi.getOverview(),
        platformApi.listAudit({ limit: 8 }),
      ]);
      setTotals(overview.totals);
      setAttention(overview.attention);
      setRecent(audit.entries);
      // Health is asked for separately: when it fails, the rest of the screen still shows.
      setHealth(await platformApi.getHealth().catch(() => null));
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{t('platform.home.title')}</h1>
          <p className="page-subtitle">{t('platform.home.subtitle')}</p>
        </div>
        <button type="button" className="btn btn-outline" onClick={() => void load()}>
          {t('platform.home.refresh')}
        </button>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {health && <HealthCard health={health} />}
      {totals && attention && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Tile
              title={t('platform.nav.organizations')}
              value={totals.organizations}
              hint={t('platform.home.newOrgs', { count: attention.newOrganizations })}
            />
            <Tile title={t('platform.col.stores')} value={totals.stores} />
            <Tile title={t('platform.col.devices')} value={totals.activeDevices} />
            <Tile title={t('platform.nav.users')} value={totals.users} />
            <Tile title={t('platform.home.blockedOrgs')} value={totals.blockedOrganizations} warn />
            <Tile
              title={t('platform.home.silent')}
              value={attention.silentDevicesCount}
              hint={t('platform.home.silentHint')}
              warn
            />
            <Tile
              title={t('platform.home.lockedUsers')}
              value={attention.lockedUsers}
              hint={t('platform.home.lockedUsersHint')}
              warn
            />
            <Tile
              title={t('platform.home.failedLogins')}
              value={attention.failedStaffLogins}
              hint={t('platform.home.failedLoginsHint')}
              warn
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section
              title={t('platform.home.silentTitle')}
              hint={t('platform.home.silentHint')}
              empty={attention.silentDevices.length === 0}
            >
              {attention.silentDevices.map((d) => (
                <button
                  key={`${d.organizationId}:${d.deviceName}:${d.lastSeenAtMs}`}
                  type="button"
                  className="flex w-full flex-wrap items-center gap-2 px-4 py-2 text-left hover:bg-slate-50"
                  onClick={() => onOpenOrganization(d.organizationId)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-900">{d.organizationName}</span>
                    <span className="block text-xs text-slate-500">
                      {d.storeName} · {d.deviceName}
                    </span>
                  </span>
                  <span className="text-xs text-slate-500">{formatMs(d.lastSeenAtMs)}</span>
                </button>
              ))}
            </Section>

            <Section
              title={t('platform.home.licenceTitle')}
              hint={t('platform.home.licenceHint')}
              empty={attention.expiringLicences.length === 0}
            >
              {attention.expiringLicences.map((l) => (
                <button
                  key={l.organizationId}
                  type="button"
                  className="flex w-full flex-wrap items-center gap-2 px-4 py-2 text-left hover:bg-slate-50"
                  onClick={() => onOpenOrganization(l.organizationId)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-900">{l.organizationName}</span>
                    <span className="block text-xs text-slate-500">{l.plan}</span>
                  </span>
                  <span className="text-xs text-slate-500">{formatMs(l.validUntilMs)}</span>
                </button>
              ))}
            </Section>
          </div>

          <section className="card">
            <div className="border-b border-slate-100 px-4 py-3">
              <h2 className="font-bold text-slate-900">{t('platform.home.recentTitle')}</h2>
              <p className="text-xs text-slate-500">{t('platform.audit.subtitle')}</p>
            </div>
            {recent.length === 0 && (
              <p className="p-4 text-sm text-slate-400">{t('platform.empty')}</p>
            )}
            <div className="divide-y divide-slate-100">
              {recent.map((e) => (
                <div key={e.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
                  <span className="w-36 text-xs text-slate-500">{formatMs(e.createdAtMs)}</span>
                  <span className="font-medium text-slate-900">{e.adminLogin}</span>
                  <span className="flex-1">{label('platform.action', e.action)}</span>
                  <span className="text-xs text-slate-500">
                    {label('platform.outcome', e.outcome)}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
