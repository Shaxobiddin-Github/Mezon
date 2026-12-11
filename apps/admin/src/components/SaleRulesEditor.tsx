import React, { useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import { type SaleRules, adminApi } from '../api-client.js';
import { describeApiError } from '../utils/format.js';

type Draft = Omit<SaleRules, 'productId'>;

/** Milli-units ("1500") to what the merchant types ("1.5"); empty for none. */
const milliToText = (v: string | null): string => {
  if (v === null) return '';
  const n = BigInt(v);
  const whole = n / 1000n;
  const frac = (n % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
};

/** "1,5" / "1.5" to milli-units; null for empty, undefined when not a positive number. */
export const textToMilli = (raw: string): string | null | undefined => {
  const v = raw.trim().replace(',', '.');
  if (v === '') return null;
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(v)) return undefined;
  const [w, f = ''] = v.split('.');
  const milli = BigInt(w) * 1000n + BigInt(f.padEnd(3, '0'));
  return milli > 0n ? milli.toString() : undefined;
};

const LICENCES = ['alcohol', 'tobacco', 'medicine', 'weapon', 'other'] as const;

/**
 * A product's sale rules: age limit, prescription, online and delivery allowed, quantity step and
 * minimum, weighed at hand-over, marking code, licence. They reach every kassa by sync.
 */
export const SaleRulesEditor: React.FC<{
  readonly productId: string;
  readonly unit: string;
  readonly onClose: () => void;
}> = ({ productId, unit, onClose }) => {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [step, setStep] = useState('');
  const [min, setMin] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    adminApi
      .getSaleRules(productId)
      .then(({ rules }) => {
        const { productId: _id, ...rest } = rules;
        setDraft(rest);
        setStep(milliToText(rules.qtyStep));
        setMin(milliToText(rules.minQty));
      })
      .catch((err: unknown) => setMessage(describeApiError(err)));
  }, [productId]);

  if (draft === null) {
    return (
      <div className="border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
        {message ?? t('admin.settings.loading')}
      </div>
    );
  }

  const flag = (key: keyof Draft, label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        className="h-5 w-5"
        checked={draft[key] === true}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.checked })}
      />
      {label}
    </label>
  );

  const save = async () => {
    const qtyStep = textToMilli(step);
    const minQty = textToMilli(min);
    if (qtyStep === undefined || minQty === undefined) {
      setMessage(t('admin.saleRules.badQty'));
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const { rules } = await adminApi.setSaleRules(productId, { ...draft, qtyStep, minQty });
      const { productId: _id, ...rest } = rules;
      setDraft(rest);
      setMessage(t('admin.products.saved'));
    } catch (err) {
      setMessage(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="space-y-3 border-t border-slate-200 bg-slate-50 px-4 py-3"
      data-testid="sale-rules"
    >
      <p className="text-xs text-slate-500">{t('admin.saleRules.hint')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          <span className="mb-1 block text-xs font-semibold text-slate-600">
            {t('admin.saleRules.minAge')}
          </span>
          <select
            className="rounded border border-slate-300 px-2 py-1"
            value={draft.minAge ?? ''}
            onChange={(e) =>
              setDraft({ ...draft, minAge: e.target.value === '' ? null : Number(e.target.value) })
            }
          >
            <option value="">{t('admin.saleRules.noAge')}</option>
            {[16, 18, 21].map((a) => (
              <option key={a} value={a}>
                {a}+
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs font-semibold text-slate-600">
            {t('admin.saleRules.licence')}
          </span>
          <select
            className="rounded border border-slate-300 px-2 py-1"
            value={draft.licenceKind ?? ''}
            onChange={(e) =>
              setDraft({ ...draft, licenceKind: e.target.value === '' ? null : e.target.value })
            }
          >
            <option value="">{t('admin.saleRules.noLicence')}</option>
            {LICENCES.map((l) => (
              <option key={l} value={l}>
                {t(`admin.saleRules.licence.${l}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs font-semibold text-slate-600">
            {t('admin.saleRules.qtyStep')} ({unit})
          </span>
          <input
            className="w-32 rounded border border-slate-300 px-2 py-1 text-base"
            inputMode="decimal"
            placeholder={t('admin.saleRules.any')}
            value={step}
            onChange={(e) => setStep(e.target.value)}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-xs font-semibold text-slate-600">
            {t('admin.saleRules.minQty')} ({unit})
          </span>
          <input
            className="w-32 rounded border border-slate-300 px-2 py-1 text-base"
            inputMode="decimal"
            placeholder={t('admin.saleRules.any')}
            value={min}
            onChange={(e) => setMin(e.target.value)}
          />
        </label>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {flag('onlineSaleAllowed', t('admin.saleRules.online'))}
        {flag('deliveryAllowed', t('admin.saleRules.delivery'))}
        {flag('prescriptionRequired', t('admin.saleRules.prescription'))}
        {flag('approxWeight', t('admin.saleRules.approxWeight'))}
        {flag('markingRequired', t('admin.saleRules.marking'))}
      </div>
      {message && <p className="text-xs text-slate-700">{message}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="rounded bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
        >
          {t('admin.products.save')}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="rounded border border-slate-300 px-3 py-1.5 text-sm"
        >
          {t('admin.products.cancel')}
        </button>
      </div>
    </div>
  );
};
