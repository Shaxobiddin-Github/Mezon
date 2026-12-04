import React, { useCallback, useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import { type PlatformAuditEntry, type PlatformUser, platformApi } from './api.js';
import {
  OneTimeSecret,
  StatusBadge,
  askReason,
  can,
  describePlatformError,
  formatMs,
  label,
} from './shared.js';

/** Cabinet users of every organization: find one by name or login, reset or block it. */
export const PlatformUsersView: React.FC = () => {
  const [rows, setRows] = useState<PlatformUser[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<{
    title: string;
    login: string | null;
    secret: string;
  } | null>(null);

  const load = useCallback(async (term: string) => {
    setError(null);
    try {
      setRows((await platformApi.listUsers(term)).users);
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, []);

  useEffect(() => {
    void load('');
  }, [load]);

  const run = async (action: () => unknown) => {
    try {
      await action();
      await load(search);
    } catch (err) {
      setError(describePlatformError(err));
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">{t('platform.users.title')}</h1>
        <p className="page-subtitle">{t('platform.users.subtitle')}</p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {secret && <OneTimeSecret {...secret} onClose={() => setSecret(null)} />}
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
      <div className="card divide-y divide-slate-100">
        {rows.length === 0 && <p className="p-4 text-sm text-slate-400">{t('platform.empty')}</p>}
        {rows.map((u) => {
          const orgId = u.organizationId ?? '';
          return (
            <div key={`${orgId}:${u.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-slate-900">{u.username}</p>
                <p className="text-xs text-slate-500">
                  {u.login ?? '—'} · {label('platform.role', u.role)} · {u.organizationName ?? ''}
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
                          void run(() => platformApi.revokeUserSessions(orgId, u.id, reason));
                      }}
                    >
                      {t('platform.user.endSessions')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-xs font-semibold text-indigo-700"
                    onClick={() => {
                      const reason = askReason(
                        t('platform.user.confirmReset', { name: u.username }),
                      );
                      if (!reason) return;
                      void run(async () => {
                        const res = await platformApi.resetUserPassword(orgId, u.id, reason);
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
                        void run(() => platformApi.setUserBlocked(orgId, u.id, block, reason));
                    }}
                  >
                    {t(u.status === 'active' ? 'platform.block' : 'platform.unblock')}
                  </button>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/** The append-only journal of superadmin actions; with `organizationId`, one organization's. */
export const PlatformAuditView: React.FC<{ readonly organizationId?: string }> = ({
  organizationId,
}) => {
  const [rows, setRows] = useState<PlatformAuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  const load = useCallback(
    async (beforeMs?: number) => {
      setError(null);
      try {
        const res = await platformApi.listAudit({
          ...(organizationId ? { organizationId } : {}),
          ...(beforeMs !== undefined ? { beforeMs } : {}),
        });
        setRows((cur) => (beforeMs === undefined ? res.entries : [...cur, ...res.entries]));
        setMore(res.entries.length === 100);
      } catch (err) {
        setError(describePlatformError(err));
      }
    },
    [organizationId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className={organizationId ? 'text-lg font-bold text-slate-900' : 'page-title'}>
          {t('platform.audit.title')}
        </h2>
        <p className="page-subtitle">{t('platform.audit.subtitle')}</p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="card overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th className="px-4 py-2">{t('platform.audit.when')}</th>
              <th className="px-4 py-2">{t('platform.audit.who')}</th>
              <th className="px-4 py-2">{t('platform.audit.action')}</th>
              <th className="px-4 py-2">{t('platform.audit.result')}</th>
              <th className="px-4 py-2">{t('platform.audit.reason')}</th>
              <th className="px-4 py-2">{t('platform.audit.address')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.id}>
                <td className="whitespace-nowrap px-4 py-2">{formatMs(e.createdAtMs)}</td>
                <td className="px-4 py-2">{e.adminLogin}</td>
                <td className="px-4 py-2">{label('platform.action', e.action)}</td>
                <td className="px-4 py-2">{label('platform.outcome', e.outcome)}</td>
                <td className="px-4 py-2 text-slate-500">{String(e.details.reason ?? '')}</td>
                <td className="px-4 py-2 font-mono text-xs">{e.ip}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-4 text-sm text-slate-400">{t('platform.empty')}</p>}
      </div>
      {more && (
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => void load(rows[rows.length - 1]?.createdAtMs)}
        >
          {t('platform.audit.more')}
        </button>
      )}
    </div>
  );
};
