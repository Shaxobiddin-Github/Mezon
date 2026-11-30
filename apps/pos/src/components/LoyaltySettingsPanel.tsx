import { t } from '@mezon/i18n';
import { type FormEvent, useEffect, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { describeHubError } from '../utils/error-text.js';
import { Icon } from './Icon.js';

/** "1,5" → 150 basis points; null when not a percent with at most 2 decimals in 0..max. */
export function percentToBp(raw: string, maxPercent: number): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (m === null) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bp <= maxPercent * 100 ? bp : null;
}

export function bpToPercent(bp: number): string {
  const whole = Math.floor(bp / 100);
  const frac = bp % 100;
  return frac === 0
    ? String(whole)
    : `${String(whole)},${String(frac).padStart(2, '0').replace(/0$/, '')}`;
}

/**
 * C25 bonus points rules (owner only): on/off, how much of the paid money comes back as points,
 * and how much of a receipt points may pay.
 */
export function LoyaltySettingsPanel(props: {
  readonly api: HubApiClient;
  readonly isOwner: boolean;
}) {
  const { api, isOwner } = props;
  const [enabled, setEnabled] = useState(false);
  const [earn, setEarn] = useState('1');
  const [maxRedeem, setMaxRedeem] = useState('50');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.getLoyaltySettings().then(
      (s) => {
        if (!alive) return;
        setEnabled(s.enabled);
        setEarn(bpToPercent(s.earnBp));
        setMaxRedeem(bpToPercent(s.maxRedeemBp));
      },
      (err: unknown) => {
        if (alive) setError(describeHubError(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [api]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setError(null);
    const earnBp = percentToBp(earn, 20);
    const maxRedeemBp = percentToBp(maxRedeem, 100);
    if (earnBp === null || maxRedeemBp === null) {
      setError(t('loyalty.settings.bad'));
      return;
    }
    try {
      await api.setLoyaltySettings({ enabled, earnBp, maxRedeemBp });
      setMessage(t('loyalty.settings.saved'));
    } catch (err) {
      setError(describeHubError(err));
    }
  };

  return (
    <form className="pos-pane pos-loyalty-settings" onSubmit={(e) => void save(e)}>
      <h3 className="pos-title-icon">
        <Icon name="star" />
        {t('loyalty.settings.title')}
      </h3>
      <p className="pos-form-hint">{t('loyalty.settings.hint')}</p>
      <label className="pos-check">
        <input
          type="checkbox"
          data-testid="loyalty-enabled"
          checked={enabled}
          disabled={!isOwner}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span>{t('loyalty.settings.enabled')}</span>
      </label>
      <div className="pos-form-row">
        <label className="pos-form-field">
          <span>{t('loyalty.settings.earn')}</span>
          <input
            className="pos-input"
            inputMode="decimal"
            data-testid="loyalty-earn"
            value={earn}
            disabled={!isOwner}
            onChange={(e) => setEarn(e.target.value)}
          />
        </label>
        <label className="pos-form-field">
          <span>{t('loyalty.settings.maxRedeem')}</span>
          <input
            className="pos-input"
            inputMode="decimal"
            data-testid="loyalty-max-redeem"
            value={maxRedeem}
            disabled={!isOwner}
            onChange={(e) => setMaxRedeem(e.target.value)}
          />
        </label>
      </div>
      {!isOwner && <p className="pos-form-hint">{t('loyalty.settings.ownerOnly')}</p>}
      {error !== null && (
        <div className="pos-error-banner" role="alert">
          {error}
        </div>
      )}
      {message !== null && <p className="pos-form-hint">{message}</p>}
      {isOwner && (
        <button type="submit" className="pos-btn pos-btn-primary" data-testid="loyalty-save">
          {t('common.save')}
        </button>
      )}
    </form>
  );
}
