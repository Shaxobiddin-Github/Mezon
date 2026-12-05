import { t } from '@mezon/i18n';
import { formatTiyinToSom, parseSomInputToTiyinString } from '@mezon/ui';
import { type FormEvent, useEffect, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { describeHubError } from '../utils/error-text.js';

/**
 * C40 (owner): how big a cash difference at shift close the cashier may leave without a
 * manager's PIN. The hub enforces it; this is only where the owner sets it.
 */
export function ShiftSettingsPanel(props: { readonly api: HubApiClient }) {
  const { api } = props;
  const [value, setValue] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getCurrentShift().then(
      (res) => setValue(formatTiyinToSom(BigInt(res.maxCashDiscrepancyWithoutOverride))),
      (err: unknown) => setError(describeHubError(err)),
    );
  }, [api]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setError(null);
    let tiyin: string;
    try {
      tiyin = parseSomInputToTiyinString(value ?? '');
    } catch {
      setError(t('smena.err.amount'));
      return;
    }
    try {
      const res = await api.updateShiftSettings({ maxCashDiscrepancyWithoutOverride: tiyin });
      setValue(formatTiyinToSom(BigInt(res.maxCashDiscrepancyWithoutOverride)));
      setMessage(t('smena.saved'));
    } catch (err) {
      setError(describeHubError(err));
    }
  };

  if (value === null) return <p className="pos-muted">{error ?? t('common.loading')}</p>;

  return (
    <form className="pos-card" data-testid="shift-settings-panel" onSubmit={(e) => void submit(e)}>
      <h3 className="pos-modal-title">{t('smena.title')}</h3>
      <p className="pos-muted">{t('smena.intro')}</p>
      <div className="pos-toolbar-row">
        <input
          className="pos-input"
          inputMode="decimal"
          aria-label={t('smena.field')}
          data-testid="shift-max-diff"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <span>{t('common.currency')}</span>
        <button type="submit" className="pos-btn pos-btn-primary" data-testid="shift-settings-save">
          {t('common.save')}
        </button>
      </div>
      {message && (
        <div className="pos-success-banner" role="status" data-testid="shift-settings-message">
          {message}
        </div>
      )}
      {error && (
        <p className="pos-form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
