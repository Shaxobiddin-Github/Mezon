import type { TradePermitDto, TradePermitsResponseDto } from '@mezon/contracts';
import { type I18nKey, t } from '@mezon/i18n';
import React, { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../api-client.js';
import { describeApiError } from '../utils/format.js';
import { dateOf, dayStartMs } from './booking/booking-logic.js';

const input = 'rounded-lg border border-slate-200 px-2 py-1.5 text-sm';
const KNOWN_KINDS = ['alcohol', 'tobacco', 'pharmacy'] as const;

/** A licence kind as people read it (known ones translated, others as typed). */
export function kindLabel(kind: string): string {
  return (KNOWN_KINDS as readonly string[]).includes(kind)
    ? t(`admin.permits.kind.${kind as (typeof KNOWN_KINDS)[number]}`)
    : kind;
}

const STATE_STYLE: Record<TradePermitDto['state'], string> = {
  in_force: 'bg-emerald-50 text-emerald-700',
  expiring: 'bg-amber-50 text-amber-800',
  expired: 'bg-red-50 text-red-700',
  not_started: 'bg-slate-100 text-slate-600',
  revoked: 'bg-slate-100 text-slate-500 line-through',
};
const stateKey = (s: TradePermitDto['state']): I18nKey => `admin.permits.state.${s}`;

/**
 * Stage 8: the merchant's trade permits (alcohol, tobacco, pharmacy …) in Settings. Licensed
 * goods are sold online only where the platform allows the kind and, when it requires one, while
 * a permit of that kind is in force. The panel shows which of the merchant's licensed goods are
 * on the online shop now and why not.
 */
export const PermitsPanel: React.FC = () => {
  const [data, setData] = useState<TradePermitsResponseDto | null>(null);
  const [editing, setEditing] = useState<TradePermitDto | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await adminApi.getPermits());
    } catch (err) {
      setError(describeApiError(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (data === null) {
    return error ? <p className="text-sm text-red-700">{error}</p> : null;
  }
  // Nothing licensed on sale and nothing registered: keep Settings short.
  if (data.productKinds.length === 0 && data.permits.length === 0 && editing === null) {
    return (
      <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <h2 className="mb-1 text-base font-bold text-slate-900">{t('admin.permits.title')}</h2>
        <p className="text-sm text-slate-500">{t('admin.permits.none')}</p>
        <button type="button" className="btn btn-soft mt-2" onClick={() => setEditing('new')}>
          + {t('admin.permits.add')}
        </button>
      </section>
    );
  }

  return (
    <section
      className="flex flex-col gap-3 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200"
      data-testid="permits-panel"
    >
      <div>
        <h2 className="text-base font-bold text-slate-900">{t('admin.permits.title')}</h2>
        <p className="text-sm text-slate-500">{t('admin.permits.subtitle')}</p>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}

      {data.productKinds.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {data.productKinds.map((k) => (
            <li
              key={k.kind}
              className={`rounded-lg px-3 py-2 ${k.sellableOnline ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}
            >
              <span className="font-semibold">{kindLabel(k.kind)}</span> ·{' '}
              {t('admin.permits.products', { count: String(k.products) })} ·{' '}
              {k.sellableOnline
                ? data.deliveryKinds.includes(k.kind)
                  ? t('admin.permits.onlineDelivery')
                  : t('admin.permits.onlinePickup')
                : !data.onlineKinds.includes(k.kind)
                  ? t('admin.permits.notAllowedRegion')
                  : t('admin.permits.needPermit')}
            </li>
          ))}
        </ul>
      )}

      {data.permits.map((p) =>
        editing !== 'new' && editing?.id === p.id ? (
          <PermitForm
            key={p.id}
            permit={p}
            onDone={() => {
              setEditing(null);
              void load();
            }}
          />
        ) : (
          <button
            key={p.id}
            type="button"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-left ring-1 ring-slate-200 hover:bg-slate-50"
            onClick={() => setEditing(p)}
          >
            <span>
              <span className="font-semibold">{kindLabel(p.kind)}</span> · №{p.number}
              {p.issuedBy ? ` · ${p.issuedBy}` : ''}
            </span>
            <span className="flex items-center gap-2 text-xs">
              {p.validUntilMs
                ? t('admin.permits.until', { date: dateOf(Number(p.validUntilMs)) })
                : t('admin.permits.noEnd')}
              <span className={`rounded-full px-2 py-0.5 font-semibold ${STATE_STYLE[p.state]}`}>
                {t(stateKey(p.state))}
              </span>
            </span>
          </button>
        ),
      )}
      {editing === 'new' ? (
        <PermitForm
          permit={null}
          onDone={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : (
        <button type="button" className="btn btn-soft w-fit" onClick={() => setEditing('new')}>
          + {t('admin.permits.add')}
        </button>
      )}
    </section>
  );
};

const PermitForm: React.FC<{
  readonly permit: TradePermitDto | null;
  readonly onDone: () => void;
}> = ({ permit, onDone }) => {
  const [kind, setKind] = useState(permit?.kind ?? 'alcohol');
  const [number, setNumber] = useState(permit?.number ?? '');
  const [issuedBy, setIssuedBy] = useState(permit?.issuedBy ?? '');
  const [from, setFrom] = useState(
    permit ? dateOf(Number(permit.validFromMs)) : dateOf(Date.now()),
  );
  const [until, setUntil] = useState(
    permit?.validUntilMs ? dateOf(Number(permit.validUntilMs)) : '',
  );
  const [revoked, setRevoked] = useState(permit?.isRevoked ?? false);
  const [msg, setMsg] = useState<string | null>(null);

  const save = async () => {
    if (!/^[a-z0-9_]{1,40}$/.test(kind)) {
      setMsg(t('admin.permits.badKind'));
      return;
    }
    if (until !== '' && until <= from) {
      setMsg(t('admin.permits.badDates'));
      return;
    }
    try {
      await adminApi.savePermit({
        ...(permit ? { id: permit.id } : {}),
        kind,
        number,
        ...(issuedBy.trim() ? { issuedBy } : {}),
        validFromMs: String(dayStartMs(from)),
        validUntilMs: until === '' ? null : String(dayStartMs(until)),
        isRevoked: revoked,
      });
      onDone();
    } catch (err) {
      setMsg(describeApiError(err));
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-indigo-200">
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.permits.kind')}
          <input
            className={input}
            list="permit-kinds"
            value={kind}
            onChange={(e) => setKind(e.target.value.trim().toLowerCase())}
          />
          <datalist id="permit-kinds">
            {KNOWN_KINDS.map((k) => (
              <option key={k} value={k}>
                {kindLabel(k)}
              </option>
            ))}
          </datalist>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.permits.number')}
          <input className={input} value={number} onChange={(e) => setNumber(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.permits.issuedBy')}
          <input className={input} value={issuedBy} onChange={(e) => setIssuedBy(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.permits.from')}
          <input
            type="date"
            className={input}
            value={from}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.permits.untilLabel')}
          <input
            type="date"
            className={input}
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
        </label>
      </div>
      {permit && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={revoked} onChange={(e) => setRevoked(e.target.checked)} />
          {t('admin.permits.revoked')}
        </label>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={number.trim() === ''}
          onClick={() => void save()}
        >
          {t('admin.permits.save')}
        </button>
        <button type="button" className="btn btn-soft" onClick={onDone}>
          {t('admin.permits.cancel')}
        </button>
        {msg && <span className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
};
