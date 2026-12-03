import React, { useCallback, useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import { QrSvg } from '../components/QrSvg.js';
import {
  type PlatformRole,
  type PlatformStaffCredentials,
  type PlatformStaffMember,
  platformApi,
} from './api.js';
import { StatusBadge, askReason, can, describePlatformError, formatMs, label } from './shared.js';

const ROLES: readonly PlatformRole[] = ['viewer', 'support', 'superadmin'];

const input = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

/** Sign-in details of a staff member, shown exactly once: password, and the code secret as a QR. */
const StaffCredentials: React.FC<{
  readonly credentials: PlatformStaffCredentials;
  readonly onClose: () => void;
}> = ({ credentials, onClose }) => (
  <div role="alert" className="card border-amber-300 bg-amber-50 p-4">
    <p className="font-semibold text-amber-900">
      {t('platform.staff.credentialsTitle', { login: credentials.login })}
    </p>
    <p className="mt-1 text-xs text-amber-800">{t('platform.secret.once')}</p>
    <div className="mt-4 flex flex-wrap gap-6">
      <div className="rounded-lg bg-white p-2">
        <QrSvg text={credentials.totpUri} label={t('platform.staff.qrLabel')} />
      </div>
      <div className="min-w-0 flex-1 space-y-3 text-sm text-slate-700">
        <p>{t('platform.staff.qrHint')}</p>
        <div>
          <p className="text-xs text-slate-500">{t('admin.login.password')}</p>
          <p className="select-all break-all font-mono text-lg text-slate-900">
            {credentials.password}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">{t('platform.staff.secret')}</p>
          <p className="select-all break-all font-mono text-slate-900">{credentials.totpSecret}</p>
        </div>
      </div>
    </div>
    <div className="mt-4 flex gap-2">
      <button
        type="button"
        className="btn btn-outline"
        onClick={() => void navigator.clipboard.writeText(credentials.password)}
      >
        {t('platform.secret.copy')}
      </button>
      <button type="button" className="btn btn-primary" onClick={onClose}>
        {t('platform.secret.done')}
      </button>
    </div>
  </div>
);

/** Platform staff: who can open this panel. Every change asks for a reason and a fresh code. */
export const PlatformStaffView: React.FC = () => {
  const [rows, setRows] = useState<PlatformStaffMember[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<PlatformStaffCredentials | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [login, setLogin] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<PlatformRole>('support');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await platformApi.listStaff()).staff);
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => unknown) => {
    setBusy(true);
    try {
      await action();
      await load();
    } catch (err) {
      setError(describePlatformError(err));
    } finally {
      setBusy(false);
    }
  };

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    const reason = askReason(t('platform.staff.confirmCreate', { login: login.trim() }));
    if (!reason) return;
    void run(async () => {
      setCredentials(
        await platformApi.createStaff({ login: login.trim(), name: name.trim(), role, reason }),
      );
      setLogin('');
      setName('');
      setShowCreate(false);
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{t('platform.staff.title')}</h1>
          <p className="page-subtitle">{t('platform.staff.subtitle')}</p>
        </div>
        {can('superadmin') && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowCreate((v) => !v)}
          >
            {t('platform.staff.add')}
          </button>
        )}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {credentials && (
        <StaffCredentials credentials={credentials} onClose={() => setCredentials(null)} />
      )}
      {showCreate && (
        <form onSubmit={create} className="card grid gap-3 p-4 sm:grid-cols-2">
          <label className="text-xs text-slate-600">
            {t('platform.staff.login')}
            <input
              className={input}
              required
              minLength={3}
              maxLength={100}
              pattern="[A-Za-z0-9][A-Za-z0-9._@+\-]{2,99}"
              autoComplete="off"
              value={login}
              onChange={(e) => setLogin(e.target.value)}
            />
          </label>
          <label className="text-xs text-slate-600">
            {t('platform.staff.name')}
            <input
              className={input}
              required
              maxLength={100}
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="text-xs text-slate-600 sm:col-span-2">
            {t('platform.staff.role')}
            <select
              className={input}
              value={role}
              onChange={(e) => setRole(e.target.value as PlatformRole)}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {label('platform.staffRole', r)}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-slate-500">
              {label('platform.staffRoleHint', role)}
            </span>
          </label>
          <p className="text-xs text-slate-500 sm:col-span-2">{t('platform.staff.createHint')}</p>
          <div className="sm:col-span-2">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {t('platform.org.create')}
            </button>
          </div>
        </form>
      )}
      <div className="card divide-y divide-slate-100">
        {rows.map((s) => (
          <div key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-slate-900">{s.name}</p>
              <p className="text-xs text-slate-500">
                {s.login} · {label('platform.staffRole', s.role)} · {t('platform.staff.lastLogin')}:{' '}
                {formatMs(s.lastLoginAtMs)}
              </p>
            </div>
            {s.self && (
              <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700">
                {t('platform.staff.you')}
              </span>
            )}
            <StatusBadge status={s.status} />
            {!s.self && can('superadmin') && (
              <>
                <select
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                  aria-label={t('platform.staff.role')}
                  value={s.role}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.value as PlatformRole;
                    const reason = askReason(
                      t('platform.staff.confirmRole', {
                        login: s.login,
                        role: label('platform.staffRole', next),
                      }),
                    );
                    if (reason) void run(() => platformApi.setStaffRole(s.login, next, reason));
                  }}
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {label('platform.staffRole', r)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-700"
                  disabled={busy}
                  onClick={() => {
                    const reason = askReason(t('platform.staff.confirmReset', { login: s.login }));
                    if (!reason) return;
                    void run(async () => {
                      setCredentials(await platformApi.resetStaff(s.login, reason));
                    });
                  }}
                >
                  {t('platform.staff.reset')}
                </button>
                <button
                  type="button"
                  className="text-xs font-semibold text-red-600"
                  disabled={busy}
                  onClick={() => {
                    const disable = s.status === 'active';
                    const reason = askReason(
                      t(
                        disable ? 'platform.staff.confirmDisable' : 'platform.staff.confirmEnable',
                        {
                          login: s.login,
                        },
                      ),
                    );
                    if (reason) {
                      void run(() => platformApi.setStaffDisabled(s.login, disable, reason));
                    }
                  }}
                >
                  {t(s.status === 'active' ? 'platform.staff.disable' : 'platform.staff.enable')}
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
