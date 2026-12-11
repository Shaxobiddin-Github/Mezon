import type { B2bBuyerDto, B2bCustomersResponseDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../api-client.js';
import { describeApiError, formatSom } from '../utils/format.js';

const input = 'rounded-lg border border-slate-200 px-2 py-1.5 text-sm';
type Customer = B2bCustomersResponseDto['customers'][number];

/** Discount typed in percent ("12.5") → basis points (1250); null when not 0..90. */
export function percentToBp(text: string): number | null {
  const s = text.trim().replace(',', '.');
  if (s === '') return 0;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
  const bp = Math.round(Number(s) * 100);
  return bp >= 0 && bp <= 9000 ? bp : null;
}

/**
 * Stage 9: wholesale (B2B) buyers of the online shop. A buyer is one of the kassa's customers
 * (their credit limit and debt are the kassa's own), with a company name, a discount and a
 * personal link. Through the link the buyer sees wholesale prices and, while the credit allows,
 * orders on credit; the debt itself is booked by the kassa when the order is handed over.
 */
export const B2bBuyersPanel: React.FC = () => {
  const [buyers, setBuyers] = useState<readonly B2bBuyerDto[] | null>(null);
  const [editing, setEditing] = useState<B2bBuyerDto | 'new' | null>(null);
  const [link, setLink] = useState<{ company: string; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setBuyers((await adminApi.getB2bBuyers()).buyers);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const done = (saved?: { company: string; link: string | null }) => {
    setEditing(null);
    if (saved?.link) setLink({ company: saved.company, url: window.location.origin + saved.link });
    void load();
  };

  return (
    <div className="card" data-testid="b2b-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900">{t('admin.b2b.title')}</h3>
          <p className="text-sm text-slate-500">{t('admin.b2b.subtitle')}</p>
        </div>
        {editing === null && (
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            + {t('admin.b2b.add')}
          </button>
        )}
      </div>
      <div className="flex flex-col gap-3 px-6 py-4">
        {error && <p className="text-sm text-red-700">{error}</p>}
        {link && (
          <div className="flex flex-col gap-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 ring-1 ring-emerald-200">
            <span className="font-semibold">
              {t('admin.b2b.linkReady', { company: link.company })}
            </span>
            <code className="break-all rounded bg-white px-2 py-1 text-xs" data-testid="b2b-link">
              {link.url}
            </code>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn btn-soft"
                onClick={() => void navigator.clipboard?.writeText(link.url)}
              >
                {t('admin.b2b.copy')}
              </button>
              <button type="button" className="btn btn-soft" onClick={() => setLink(null)}>
                {t('admin.b2b.hide')}
              </button>
            </div>
            <span className="text-xs">{t('admin.b2b.linkOnce')}</span>
          </div>
        )}
        {editing === 'new' && <BuyerForm buyer={null} onDone={done} />}
        {buyers !== null && buyers.length === 0 && editing === null && (
          <p className="text-sm text-slate-500">{t('admin.b2b.none')}</p>
        )}
        {(buyers ?? []).map((b) =>
          editing !== 'new' && editing?.id === b.id ? (
            <BuyerForm key={b.id} buyer={b} onDone={done} />
          ) : (
            <button
              key={b.id}
              type="button"
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm ring-1 ring-slate-200 hover:bg-slate-50 ${b.isActive ? '' : 'opacity-60'}`}
              onClick={() => setEditing(b)}
              data-testid="b2b-buyer"
            >
              <span>
                <span className="font-semibold">{b.companyName}</span>
                {b.tin ? ` · ${t('admin.b2b.tinShort')} ${b.tin}` : ''} · {b.customerName}
                {b.customerPhone ? ` · ${b.customerPhone}` : ''}
                {!b.isActive && ` · ${t('admin.b2b.off')}`}
              </span>
              <span className="flex flex-wrap items-center gap-2 text-xs">
                {b.discountBp > 0 && (
                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700">
                    −{b.discountBp / 100}%
                  </span>
                )}
                <span>
                  {t('admin.b2b.debt')}: {formatSom(b.debt)}
                </span>
                {BigInt(b.overdue) > 0n && (
                  <span className="rounded-full bg-red-50 px-2 py-0.5 font-semibold text-red-700">
                    {t('admin.b2b.overdue')}: {formatSom(b.overdue)}
                  </span>
                )}
                {b.creditAllowed ? (
                  <span>
                    {t('admin.b2b.creditLeft')}:{' '}
                    {b.creditLimit === null ? t('admin.b2b.noLimit') : formatSom(b.creditLeft)}
                  </span>
                ) : (
                  <span>{t('admin.b2b.noCredit')}</span>
                )}
              </span>
            </button>
          ),
        )}
        <p className="text-xs text-slate-500">{t('admin.b2b.howItWorks')}</p>
      </div>
    </div>
  );
};

const BuyerForm: React.FC<{
  readonly buyer: B2bBuyerDto | null;
  readonly onDone: (saved?: { company: string; link: string | null }) => void;
}> = ({ buyer, onDone }) => {
  const [customer, setCustomer] = useState<Customer | null>(
    buyer
      ? {
          id: buyer.customerId,
          fullName: buyer.customerName,
          phone: buyer.customerPhone,
          creditLimit: buyer.creditLimit,
        }
      : null,
  );
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly Customer[]>([]);
  const [company, setCompany] = useState(buyer?.companyName ?? '');
  const [tin, setTin] = useState(buyer?.tin ?? '');
  const [discount, setDiscount] = useState(buyer ? String(buyer.discountBp / 100) : '0');
  const [credit, setCredit] = useState(buyer?.creditAllowed ?? true);
  const [active, setActive] = useState(buyer?.isActive ?? true);
  const [note, setNote] = useState(buyer?.note ?? '');
  const [newLink, setNewLink] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (customer !== null || query.trim().length < 2) {
      setFound([]);
      return undefined;
    }
    const timer = setTimeout(() => {
      adminApi
        .searchB2bCustomers(query.trim())
        .then((r) => setFound(r.customers))
        .catch((err: unknown) => setMsg(describeApiError(err)));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, customer]);

  const save = async () => {
    const bp = percentToBp(discount);
    if (customer === null) {
      setMsg(t('admin.b2b.pickCustomer'));
      return;
    }
    if (bp === null) {
      setMsg(t('admin.b2b.badDiscount'));
      return;
    }
    if (tin.trim() !== '' && !/^\d{9,14}$/.test(tin.trim())) {
      setMsg(t('admin.b2b.badTin'));
      return;
    }
    try {
      const r = await adminApi.saveB2bBuyer({
        ...(buyer ? { id: buyer.id } : {}),
        customerId: customer.id,
        companyName: company,
        ...(tin.trim() ? { tin: tin.trim() } : {}),
        discountBp: bp,
        creditAllowed: credit,
        isActive: active,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(newLink ? { newLink: true } : {}),
      });
      onDone({ company: r.buyer.companyName, link: r.link });
    } catch (err) {
      setMsg(describeApiError(err));
    }
  };

  return (
    <div
      className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-indigo-200"
      data-testid="b2b-form"
    >
      {customer === null ? (
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.b2b.customer')}
          <input
            className={input}
            value={query}
            placeholder={t('admin.b2b.customerSearch')}
            onChange={(e) => setQuery(e.target.value)}
          />
          {found.length > 0 && (
            <ul className="flex flex-col rounded-lg ring-1 ring-slate-200">
              {found.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="w-full px-3 py-1.5 text-left hover:bg-slate-50"
                    onClick={() => {
                      setCustomer(c);
                      if (company.trim() === '') setCompany(c.fullName);
                    }}
                  >
                    {c.fullName}
                    {c.phone ? ` · ${c.phone}` : ''}
                    {c.creditLimit !== null
                      ? ` · ${t('admin.b2b.limit')}: ${formatSom(c.creditLimit)}`
                      : ''}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <span className="text-xs text-slate-500">{t('admin.b2b.customerHint')}</span>
        </label>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">{customer.fullName}</span>
          {customer.phone && <span>{customer.phone}</span>}
          <span className="text-slate-500">
            {t('admin.b2b.limit')}:{' '}
            {customer.creditLimit === null
              ? t('admin.b2b.noLimit')
              : formatSom(customer.creditLimit)}
          </span>
          {buyer === null && (
            <button type="button" className="btn btn-soft" onClick={() => setCustomer(null)}>
              {t('admin.b2b.change')}
            </button>
          )}
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.b2b.company')}
          <input className={input} value={company} onChange={(e) => setCompany(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.b2b.tin')}
          <input
            className={input}
            inputMode="numeric"
            value={tin}
            onChange={(e) => setTin(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('admin.b2b.discount')}
          <input
            className={input}
            inputMode="decimal"
            value={discount}
            onChange={(e) => setDiscount(e.target.value)}
          />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        {t('admin.b2b.note')}
        <input className={input} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={credit} onChange={(e) => setCredit(e.target.checked)} />
        {t('admin.b2b.creditAllowed')}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        {t('admin.b2b.active')}
      </label>
      {buyer && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={newLink} onChange={(e) => setNewLink(e.target.checked)} />
          {t('admin.b2b.newLink')}
        </label>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={company.trim() === '' || customer === null}
          onClick={() => void save()}
        >
          {t('admin.b2b.save')}
        </button>
        <button type="button" className="btn btn-soft" onClick={() => onDone()}>
          {t('admin.b2b.cancel')}
        </button>
        {msg && <span className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
};
