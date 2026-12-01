import React, { useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import {
  AdminApiError,
  type CloudKassaPhoneCode,
  type CloudKassaStatus,
  adminApi,
} from '../api-client.js';
import { describeApiError, formatDateTime } from '../utils/format.js';
import { Icon } from './Icon.js';

/** An action behind a button (busy flag and error handling are shared). */
interface Task {
  (): Promise<void>;
}

const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

/** Same rule as the kassa (6–12 digits, not all equal, not a straight run). */
export function isStrongPin(pin: string): boolean {
  if (!/^\d{6,12}$/.test(pin)) return false;
  let same = true;
  let up = true;
  let down = true;
  for (let i = 1; i < pin.length; i++) {
    const d = pin.charCodeAt(i) - pin.charCodeAt(i - 1);
    if (d !== 0) same = false;
    if (d !== 1) up = false;
    if (d !== -1) down = false;
  }
  return !(same || up || down);
}

function errorText(err: unknown): string {
  if (err instanceof AdminApiError) {
    if (err.message === 'AUTH_INVALID_CREDENTIALS') return t('admin.cloudKassa.error.pin');
    if (err.message === 'AUTH_RATE_LIMITED') return t('admin.cloudKassa.error.locked');
    if (err.message === 'SETUP_ALREADY_COMPLETED') return t('admin.cloudKassa.error.already');
    if (err.status === 402) return t('admin.cloudKassa.error.planLimit');
    if (err.status === 502) return t('admin.cloudKassa.error.unreachable');
  }
  return describeApiError(err);
}

function cabinetText(cabinet: string): string {
  if (cabinet === 'linked') return t('admin.cloudKassa.cabinet.linked');
  if (cabinet === 'store_has_kassa') return t('admin.cloudKassa.cabinet.store_has_kassa');
  return t('admin.cloudKassa.cabinet.other');
}

const PhoneSteps: React.FC<{ readonly result: CloudKassaPhoneCode }> = ({ result }) => (
  <div className="card space-y-4 border-indigo-200 p-5" data-testid="cloud-kassa-code">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-sm font-medium text-slate-600">{t('admin.cloudKassa.codeTitle')}</p>
        <p className="font-mono text-4xl font-extrabold tracking-widest text-indigo-700">
          {result.code}
        </p>
      </div>
      <p className="text-xs text-slate-500">
        {t('admin.cloudKassa.codeUntil', { until: formatDateTime(String(result.expiresAtMs)) })}
      </p>
    </div>
    <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
      <li>{t('admin.cloudKassa.step1')}</li>
      <li>{t('admin.cloudKassa.step2')}</li>
      <li>{t('admin.cloudKassa.step3', { domain: result.domain, code: result.code })}</li>
      <li>{t('admin.cloudKassa.step4')}</li>
    </ol>
    {result.cabinet !== undefined && (
      <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
        {cabinetText(result.cabinet)}
      </p>
    )}
  </div>
);

/**
 * C27: the owner opens the cloud kassa ("kompyutersiz rejim") from the cabinet and connects phones
 * with a code. No server commands.
 */
export const CloudKassaView: React.FC = () => {
  const [status, setStatus] = useState<CloudKassaStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fullName, setFullName] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [result, setResult] = useState<CloudKassaPhoneCode | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      setStatus(await adminApi.getCloudKassa());
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const run = async (fn: Task) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const openKassa = () =>
    run(async () => {
      setResult(await adminApi.setupCloudKassa({ fullName: fullName.trim(), pin }));
      setPin('');
      setPin2('');
      await load();
    });

  const submitSetup = (e: React.FormEvent) => {
    e.preventDefault();
    if (pin !== pin2) {
      setError(t('admin.cloudKassa.pinMismatch'));
      return;
    }
    if (!isStrongPin(pin)) {
      setError(t('admin.cloudKassa.pinWeak'));
      return;
    }
    void openKassa();
  };

  const getCode = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setResult(await adminApi.cloudKassaPhoneCode(pin));
      setPin('');
    });
  };

  const linkCabinet = () =>
    void run(async () => {
      const res = await adminApi.linkCloudKassaCabinet(pin);
      setNotice(cabinetText(res.cabinet));
      setPin('');
      await load();
    });

  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="page-title">{t('admin.cloudKassa.title')}</h1>
        <p className="page-subtitle">{t('admin.cloudKassa.subtitle')}</p>
      </div>
      <button type="button" className="btn btn-soft" onClick={() => void load()}>
        <Icon name="refresh" className="h-4 w-4" />
        {t('admin.refresh')}
      </button>
    </div>
  );

  if (status === null) {
    return (
      <div className="space-y-6">
        {header}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="cloud-kassa-view">
      {header}
      {error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>
      )}

      {!status.available && (
        <div className="card p-5 text-sm text-slate-600">{t('admin.cloudKassa.notAvailable')}</div>
      )}
      {status.available && !status.reachable && (
        <div className="card p-5 text-sm text-amber-700">{t('admin.cloudKassa.unreachable')}</div>
      )}

      {status.available && status.reachable && (
        <>
          <div className="card flex flex-wrap items-center justify-between gap-3 p-5">
            <div>
              <p className="text-xs font-medium text-slate-500">{t('admin.cloudKassa.address')}</p>
              <p className="font-mono text-base font-semibold text-slate-900">{status.domain}</p>
            </div>
            {!status.needsSetup && (
              <span
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  status.cabinetLinked
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-amber-50 text-amber-700'
                }`}
              >
                {status.cabinetLinked
                  ? t('admin.cloudKassa.cabinetLinked')
                  : t('admin.cloudKassa.cabinetNotLinked')}
              </span>
            )}
          </div>

          {status.needsSetup ? (
            <form className="card max-w-xl space-y-4 p-5" onSubmit={submitSetup}>
              <div>
                <p className="text-base font-semibold text-slate-900">
                  {t('admin.cloudKassa.setupTitle')}
                </p>
                <p className="text-xs text-slate-500">{t('admin.cloudKassa.setupHelp')}</p>
              </div>
              <label className="block space-y-1 text-sm">
                <span className="font-medium text-slate-600">{t('admin.cloudKassa.fullName')}</span>
                <input
                  className={input}
                  maxLength={120}
                  required
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-1 text-sm">
                  <span className="font-medium text-slate-600">{t('admin.cloudKassa.pin')}</span>
                  <input
                    className={input}
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    required
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span className="font-medium text-slate-600">
                    {t('admin.cloudKassa.pinAgain')}
                  </span>
                  <input
                    className={input}
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    required
                    value={pin2}
                    onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))}
                  />
                </label>
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || fullName.trim() === ''}
                data-testid="cloud-kassa-open"
              >
                {t('admin.cloudKassa.open')}
              </button>
            </form>
          ) : (
            <form className="card max-w-xl space-y-4 p-5" onSubmit={getCode}>
              <div>
                <p className="text-base font-semibold text-slate-900">
                  {t('admin.cloudKassa.phoneTitle')}
                </p>
                <p className="text-xs text-slate-500">{t('admin.cloudKassa.phoneHelp')}</p>
              </div>
              <label className="block max-w-xs space-y-1 text-sm">
                <span className="font-medium text-slate-600">{t('admin.cloudKassa.pin')}</span>
                <input
                  className={input}
                  type="password"
                  inputMode="numeric"
                  autoComplete="current-password"
                  maxLength={12}
                  required
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || pin.length < 6}
                  data-testid="cloud-kassa-get-code"
                >
                  {t('admin.cloudKassa.getCode')}
                </button>
                {!status.cabinetLinked && (
                  <button
                    type="button"
                    className="btn btn-soft"
                    disabled={busy || pin.length < 6}
                    onClick={linkCabinet}
                  >
                    {t('admin.cloudKassa.linkCabinet')}
                  </button>
                )}
              </div>
            </form>
          )}
        </>
      )}

      {result && <PhoneSteps result={result} />}
    </div>
  );
};
