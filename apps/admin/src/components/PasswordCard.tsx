import React, { useState } from 'react';
import { type I18nKey, t } from '@mezon/i18n';
import { AdminApiError, adminApi } from '../api-client.js';

const MIN_LENGTH = 10;

/** The signed-in owner or manager changes their own cabinet password. */
export const PasswordCard: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<I18nKey | null>(null);
  const [done, setDone] = useState(false);

  const reset = () => {
    setCurrent('');
    setNext('');
    setRepeat('');
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDone(false);
    if (next.length < MIN_LENGTH) return setError('admin.password.tooShort');
    if (next !== repeat) return setError('admin.password.mismatch');
    if (next === current) return setError('admin.password.same');
    setBusy(true);
    setError(null);
    try {
      await adminApi.changePassword(current, next);
      reset();
      setOpen(false);
      setDone(true);
    } catch (err) {
      const status = err instanceof AdminApiError ? err.status : 0;
      setError(
        status === 403
          ? 'admin.password.wrongCurrent'
          : status === 429
            ? 'admin.password.tooMany'
            : 'admin.password.failed',
      );
    } finally {
      setBusy(false);
    }
  };

  const field = (
    id: string,
    label: I18nKey,
    value: string,
    onChange: (v: string) => void,
    autoComplete: string,
  ) => (
    <label className="block text-sm text-slate-700" htmlFor={id}>
      {t(label)}
      <input
        id={id}
        data-testid={id}
        type="password"
        required
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />
    </label>
  );

  return (
    <div data-testid="admin-password-card" className="card space-y-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-base font-semibold text-slate-900">{t('admin.password.title')}</div>
          <div className="text-xs text-slate-500">{t('admin.password.hint')}</div>
        </div>
        {!open && (
          <button
            type="button"
            data-testid="admin-password-open"
            className="btn btn-outline"
            onClick={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            {t('admin.password.change')}
          </button>
        )}
      </div>
      {done && (
        <div role="status" className="text-sm text-emerald-700">
          {t('admin.password.done')}
        </div>
      )}
      {open && (
        <form className="max-w-sm space-y-3" onSubmit={(e) => void submit(e)}>
          {field(
            'admin-password-current',
            'admin.password.current',
            current,
            setCurrent,
            'current-password',
          )}
          {field('admin-password-new', 'admin.password.new', next, setNext, 'new-password')}
          {field(
            'admin-password-repeat',
            'admin.password.repeat',
            repeat,
            setRepeat,
            'new-password',
          )}
          {error && (
            <div role="alert" className="text-sm text-red-700">
              {t(error)}
            </div>
          )}
          <div className="flex gap-2">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {t('admin.password.save')}
            </button>
            <button
              type="button"
              className="btn btn-outline"
              disabled={busy}
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              {t('admin.password.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
