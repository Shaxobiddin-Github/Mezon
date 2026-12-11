import React, { useEffect, useState } from 'react';
import type { AdminShopProductDto, ShopOrderDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { adminApi } from '../api-client.js';
import { describeApiError, formatSom, unitLabel } from '../utils/format.js';
import { textToMilli } from './SaleRulesEditor.js';

/** A sample number, the same in every language. */
const PHONE_EXAMPLE = '+998 90 123 45 67';

/**
 * An order taken by phone or at the counter, entered by staff: priced by the server like a
 * shop order. In a branch without a kassa its goods leave stock per the merchant setting.
 */
export const PhoneOrderForm: React.FC<{
  readonly products: readonly AdminShopProductDto[];
  readonly onCreated: (order: ShopOrderDto) => void;
  readonly onClose: () => void;
}> = ({ products, onCreated, onClose }) => {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [fulfilment, setFulfilment] = useState<'pickup' | 'delivery'>('pickup');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<{ productId: string; qty: string }[]>([]);
  const [pick, setPick] = useState('');
  const [zones, setZones] = useState<{ id: string; name: string }[]>([]);
  const [zone, setZone] = useState('');
  const [methods, setMethods] = useState<('cash' | 'card' | 'transfer')[]>(['cash']);
  const [payment, setPayment] = useState<'cash' | 'card' | 'transfer'>('cash');
  const [busy, setBusy] = useState(false);

  // The merchant's delivery zones and payment methods (organization values in force).
  useEffect(() => {
    adminApi
      .getMerchantSettings(null)
      .then(({ settings }) => {
        const value = (key: string) => settings.find((s) => s.key === key)?.value;
        const z = value('shop.delivery.zones');
        if (Array.isArray(z)) {
          setZones(
            z.flatMap((x: unknown) =>
              typeof x === 'object' && x !== null && 'id' in x && 'name' in x
                ? [{ id: String(x.id), name: String(x.name) }]
                : [],
            ),
          );
        }
        const m = value('shop.payment.methods');
        if (Array.isArray(m) && m.length > 0) {
          const list = m.filter(
            (x): x is 'cash' | 'card' | 'transfer' =>
              x === 'cash' || x === 'card' || x === 'transfer',
          );
          if (list.length > 0) {
            setMethods(list);
            setPayment(list[0]);
          }
        }
      })
      .catch(() => undefined);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const onSale = products.filter((p) => p.isPublished);
  const byId = new Map(products.map((p) => [p.productId, p]));

  const submit = async () => {
    setError(null);
    const out = [];
    for (const l of lines) {
      const qty = textToMilli(l.qty);
      if (qty === null || qty === undefined) {
        setError(t('admin.stock.badQty'));
        return;
      }
      out.push({ productId: l.productId, qty });
    }
    if (out.length === 0 || name.trim().length < 2) {
      setError(t('admin.phoneOrder.fill'));
      return;
    }
    setBusy(true);
    try {
      const { order } = await adminApi.createShopOrder({
        customerName: name.trim(),
        customerPhone: phone,
        fulfilment,
        ...(fulfilment === 'delivery' ? { address: address.trim() } : {}),
        ...(fulfilment === 'delivery' && zone ? { deliveryZone: zone } : {}),
        paymentMethod: payment,
        ...(note.trim() ? { note: note.trim() } : {}),
        lines: out,
      });
      onCreated(order);
    } catch (err) {
      setError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="space-y-3 border-b border-slate-100 bg-slate-50 px-6 py-4"
      data-testid="phone-order"
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <input
          className="rounded-lg border border-slate-200 px-3 py-2 text-base"
          placeholder={t('admin.phoneOrder.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="rounded-lg border border-slate-200 px-3 py-2 text-base"
          placeholder={PHONE_EXAMPLE}
          inputMode="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        {(['pickup', 'delivery'] as const).map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={fulfilment === f}
            className={`rounded-lg px-3 py-2 text-sm font-semibold ${
              fulfilment === f
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-700 ring-1 ring-slate-200'
            }`}
            onClick={() => setFulfilment(f)}
          >
            {t(`admin.shop.${f}`)}
          </button>
        ))}
      </div>
      {fulfilment === 'delivery' && (
        <input
          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
          placeholder={t('admin.phoneOrder.address')}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      )}
      {fulfilment === 'delivery' && zones.length > 0 && (
        <select
          className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
          value={zone}
          onChange={(e) => setZone(e.target.value)}
        >
          <option value="">{t('shop.public.zonePick')}</option>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>
              {z.name}
            </option>
          ))}
        </select>
      )}
      {methods.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {methods.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={payment === m}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                payment === m
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white text-slate-700 ring-1 ring-slate-200'
              }`}
              onClick={() => setPayment(m)}
            >
              {t(`shop.public.pay.${m}`)}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <select
          className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm"
          value={pick}
          onChange={(e) => setPick(e.target.value)}
        >
          <option value="">{t('admin.stock.pickProduct')}</option>
          {onSale.map((p) => (
            <option key={p.productId} value={p.productId}>
              {p.name} · {formatSom(p.price)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-slate-700 ring-1 ring-slate-200"
          onClick={() => {
            if (pick && !lines.some((l) => l.productId === pick)) {
              setLines([...lines, { productId: pick, qty: '1' }]);
            }
            setPick('');
          }}
        >
          {t('admin.stock.addLine')}
        </button>
      </div>
      {lines.length > 0 && (
        <ul className="space-y-1 text-sm">
          {lines.map((l, idx) => {
            const p = byId.get(l.productId);
            return (
              <li key={l.productId} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{p?.name ?? l.productId}</span>
                <input
                  className="w-20 rounded border border-slate-300 px-2 py-1 text-base"
                  inputMode="decimal"
                  value={l.qty}
                  onChange={(e) =>
                    setLines(lines.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x)))
                  }
                />
                <span className="w-10 text-xs text-slate-500">{p ? unitLabel(p.unit) : ''}</span>
                <button
                  type="button"
                  className="text-xs font-semibold text-red-600"
                  onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                >
                  {t('admin.stock.removeLine')}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <input
        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base"
        placeholder={t('admin.stock.note')}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {error && <p className="text-sm font-semibold text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          className="btn btn-primary"
          data-testid="phone-order-submit"
          onClick={() => void submit()}
        >
          {t('admin.phoneOrder.submit')}
        </button>
        <button type="button" className="btn btn-outline" onClick={onClose}>
          {t('admin.products.cancel')}
        </button>
      </div>
    </div>
  );
};
