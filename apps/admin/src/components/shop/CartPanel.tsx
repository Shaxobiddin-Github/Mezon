import type { PublicDeliveryZoneDto, PublicShopProductDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useState } from 'react';
import { formatSom } from '../../utils/format.js';
import { ProductPhoto, QtyStepper } from './ProductCard.js';
import {
  type CartLine,
  cartMinAge,
  formatPhoneInput,
  isValidPhone,
  pickupOnlyLines,
} from './shop-logic.js';
import { Sheet } from './Sheet.js';
import { ShopIcon } from './ShopIcon.js';

/** A sample number, the same in every language. */
const PHONE_EXAMPLE = '+998 90 123 45 67';

export interface CheckoutForm {
  readonly name: string;
  readonly phone: string;
  readonly fulfilment: 'pickup' | 'delivery';
  readonly address: string;
  readonly note: string;
  /** The shopper ticked "I am old enough" (asked only when the cart has age-limited goods). */
  readonly ageConfirmed?: boolean;
  /** Delivery zone id (when the merchant has zones). */
  readonly deliveryZone?: string;
  readonly paymentMethod?: 'cash' | 'card' | 'transfer' | 'credit';
}

export interface DeliveryRules {
  /** Fee without zones and the goods total from which delivery is free (0 = never), tiyin. */
  readonly fee: bigint;
  readonly freeFrom: bigint;
  readonly zones: readonly PublicDeliveryZoneDto[];
}

/** Fee and minimum in force for the chosen way and zone (zone values win where set). */
export function deliveryQuote(
  rules: DeliveryRules,
  form: Pick<CheckoutForm, 'fulfilment' | 'deliveryZone'>,
  goodsTotal: bigint,
  shopMinimum: bigint,
): { readonly fee: bigint; readonly minimum: bigint; readonly zoneMissing: boolean } {
  if (form.fulfilment !== 'delivery') return { fee: 0n, minimum: shopMinimum, zoneMissing: false };
  let fee = rules.fee;
  let freeFrom = rules.freeFrom;
  let minimum = shopMinimum;
  if (rules.zones.length > 0) {
    const zone = rules.zones.find((z) => z.id === form.deliveryZone);
    if (zone === undefined) return { fee: 0n, minimum, zoneMissing: true };
    fee = BigInt(zone.fee);
    if (BigInt(zone.freeFrom) > 0n) freeFrom = BigInt(zone.freeFrom);
    if (BigInt(zone.minOrder) > minimum) minimum = BigInt(zone.minOrder);
  }
  if (freeFrom > 0n && goodsTotal >= freeFrom) fee = 0n;
  return { fee, minimum, zoneMissing: false };
}

/** C33: the cart (lines, quantities, total) and, on the next step, the order form. */
export const CartPanel: React.FC<{
  readonly lines: readonly CartLine[];
  readonly total: bigint;
  readonly initialForm: CheckoutForm;
  /** What the merchant offers; the form shows only these. */
  readonly fulfilmentModes?: readonly ('pickup' | 'delivery')[];
  /** Smallest goods total in tiyin; 0 = none. */
  readonly minOrderTotal?: bigint;
  /** Age-limited goods need the shopper's tick (merchant setting, on by default). */
  readonly ageConfirmationRequired?: boolean;
  readonly delivery?: DeliveryRules;
  /** Payment methods the merchant takes at hand-over. */
  readonly paymentMethods?: readonly ('cash' | 'card' | 'transfer' | 'credit')[];
  readonly sending: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onBump: (p: PublicShopProductDto, dir: 1 | -1, key?: string) => void;
  /** Removes one cart line (its key: product id with chosen options). */
  readonly onRemove: (key: string) => void;
  readonly onClear: () => void;
  readonly onOpenProduct: (p: PublicShopProductDto) => void;
  readonly onPlace: (form: CheckoutForm) => void;
}> = ({
  lines,
  total,
  initialForm,
  fulfilmentModes = ['pickup', 'delivery'],
  minOrderTotal = 0n,
  ageConfirmationRequired = true,
  delivery = { fee: 0n, freeFrom: 0n, zones: [] },
  paymentMethods = ['cash'],
  sending,
  error,
  onClose,
  onBump,
  onRemove,
  onClear,
  onOpenProduct,
  onPlace,
}) => {
  const [step, setStep] = useState<'cart' | 'checkout'>('cart');
  const [form, setForm] = useState<CheckoutForm>(initialForm);
  const [touched, setTouched] = useState(false);
  const set = <K extends keyof CheckoutForm>(k: K, v: CheckoutForm[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  const nameBad = form.name.trim().length < 2;
  const phoneBad = !isValidPhone(form.phone);
  const addressBad = form.fulfilment === 'delivery' && form.address.trim().length < 3;
  const quote = deliveryQuote(delivery, form, total, minOrderTotal);
  const belowMinimum = total < quote.minimum;
  const zoneBad = quote.zoneMissing;
  const payment = form.paymentMethod ?? paymentMethods[0] ?? 'cash';
  const pickupOnly = pickupOnlyLines(lines);
  const deliveryBad = form.fulfilment === 'delivery' && pickupOnly.length > 0;
  const minAge = ageConfirmationRequired ? cartMinAge(lines) : null;
  const ageBad = minAge !== null && form.ageConfirmed !== true;
  const invalid =
    nameBad || phoneBad || addressBad || belowMinimum || deliveryBad || ageBad || zoneBad;
  const count = lines.length;

  const place = () => {
    setTouched(true);
    if (!invalid) onPlace({ ...form, paymentMethod: payment });
  };

  const fieldClass = (bad: boolean) =>
    `w-full rounded-xl border bg-white px-3.5 py-3 text-[15px] outline-none transition focus:ring-2 ${
      touched && bad
        ? 'border-red-300 focus:ring-red-200'
        : 'border-slate-200 focus:border-indigo-400 focus:ring-indigo-100'
    }`;

  return (
    <Sheet onClose={onClose} variant="side" label={t('shop.public.cartTitle')} testId="shop-cart">
      <header className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 sm:px-5 sm:py-4">
        {step === 'checkout' && (
          <button
            type="button"
            className="grid h-9 w-9 place-items-center rounded-full text-slate-600 hover:bg-slate-100"
            aria-label={t('shop.public.back')}
            onClick={() => setStep('cart')}
          >
            <ShopIcon name="back" />
          </button>
        )}
        <h2 className="flex-1 text-lg font-bold text-slate-900">
          {step === 'cart' ? t('shop.public.cartTitle') : t('shop.public.checkout')}
          {step === 'cart' && count > 0 && (
            <span className="ml-2 text-sm font-medium text-slate-400">
              {t('shop.public.productsCount', { count: String(count) })}
            </span>
          )}
        </h2>
        {step === 'cart' && count > 0 && (
          <button
            type="button"
            className="rounded-lg px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-red-600"
            onClick={onClear}
          >
            {t('shop.public.clearCart')}
          </button>
        )}
        <button
          type="button"
          className="grid h-9 w-9 place-items-center rounded-full text-slate-500 hover:bg-slate-100"
          aria-label={t('admin.menu.close')}
          onClick={onClose}
        >
          <ShopIcon name="close" />
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        {count === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
            <span className="grid h-16 w-16 place-items-center rounded-full bg-indigo-50 text-indigo-500">
              <ShopIcon name="bag" className="h-8 w-8" />
            </span>
            <p className="text-base font-bold text-slate-900">{t('shop.public.cartEmpty')}</p>
            <p className="text-sm text-slate-500">{t('shop.public.cartEmptyHint')}</p>
            <button
              type="button"
              className="mt-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white"
              onClick={onClose}
            >
              {t('shop.public.continue')}
            </button>
          </div>
        ) : step === 'cart' ? (
          <ul className="divide-y divide-slate-100">
            {lines.map((l) => (
              <li key={l.key} className="flex gap-3 px-4 py-3 sm:px-5" data-testid="shop-cart-line">
                <button
                  type="button"
                  className="shrink-0"
                  onClick={() => onOpenProduct(l.product)}
                  aria-label={l.product.name}
                >
                  <ProductPhoto
                    product={l.product}
                    className="h-20 w-20 rounded-xl"
                    letterClass="text-2xl"
                  />
                </button>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex items-start gap-2">
                    <p className="line-clamp-2 flex-1 text-sm leading-snug text-slate-800">
                      {l.product.minAge ? (
                        <span className="mr-1 rounded bg-red-50 px-1 text-xs font-bold text-red-700">
                          {l.product.minAge}+
                        </span>
                      ) : null}
                      {l.product.name}
                      {l.options.length > 0 && (
                        <span className="block text-xs text-slate-500">
                          {l.options.map((o) => o.name).join(', ')}
                        </span>
                      )}
                    </p>
                    <button
                      type="button"
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={t('shop.public.remove')}
                      onClick={() => onRemove(l.key)}
                    >
                      <ShopIcon name="trash" className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <div className="w-36">
                      <QtyStepper
                        product={l.product}
                        qty={l.qty}
                        onBump={(dir) => onBump(l.product, dir, l.key)}
                      />
                    </div>
                    <span className="text-[15px] font-bold text-slate-900 tabular-nums">
                      {formatSom(l.total.toString())}
                    </span>
                  </div>
                  {!l.product.available && (
                    <p className="text-xs font-semibold text-amber-600">
                      {t('shop.public.soldOut')}
                    </p>
                  )}
                  {l.product.approxWeight && (
                    <p className="text-xs text-slate-500">{t('shop.public.approxWeight')}</p>
                  )}
                  {l.product.deliveryAllowed === false && (
                    <p className="text-xs text-slate-500">{t('shop.public.pickupOnly')}</p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-5 px-4 py-4 sm:px-5">
            <section className="space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900">{t('shop.public.contact')}</h3>
              <div>
                <input
                  className={fieldClass(nameBad)}
                  placeholder={t('shop.public.name')}
                  autoComplete="name"
                  value={form.name}
                  data-testid="shop-name"
                  onChange={(e) => set('name', e.target.value)}
                />
                {touched && nameBad && (
                  <p className="mt-1 text-xs text-red-600">{t('shop.public.nameInvalid')}</p>
                )}
              </div>
              <div>
                <input
                  className={fieldClass(phoneBad)}
                  placeholder={PHONE_EXAMPLE}
                  inputMode="tel"
                  autoComplete="tel"
                  value={form.phone}
                  data-testid="shop-phone"
                  onChange={(e) => set('phone', formatPhoneInput(e.target.value))}
                />
                {touched && phoneBad && (
                  <p className="mt-1 text-xs text-red-600">{t('shop.public.phoneInvalid')}</p>
                )}
              </div>
            </section>

            <section className="space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900">{t('shop.public.receive')}</h3>
              <div className={`grid gap-2 ${fulfilmentModes.length > 1 ? 'grid-cols-2' : ''}`}>
                {fulfilmentModes.map((f) => {
                  const on = form.fulfilment === f;
                  return (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={on}
                      onClick={() => set('fulfilment', f)}
                      className={`flex flex-col items-start gap-1 rounded-2xl p-3 text-left ring-1 transition ${
                        on
                          ? 'bg-indigo-50 ring-2 ring-indigo-500'
                          : 'bg-white ring-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <ShopIcon
                        name={f === 'pickup' ? 'store' : 'truck'}
                        className={`h-5 w-5 ${on ? 'text-indigo-600' : 'text-slate-500'}`}
                      />
                      <span className="text-sm font-semibold text-slate-900">
                        {t(`shop.public.${f}`)}
                      </span>
                      <span className="text-xs text-slate-500">{t(`shop.public.${f}Hint`)}</span>
                    </button>
                  );
                })}
              </div>
              {deliveryBad && (
                <p
                  className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800"
                  data-testid="shop-pickup-only"
                >
                  {t('shop.public.pickupOnlyItems', {
                    names: pickupOnly.map((l) => l.product.name).join(', '),
                  })}
                </p>
              )}
              {form.fulfilment === 'delivery' && (
                <div>
                  <input
                    className={fieldClass(addressBad)}
                    placeholder={t('shop.public.address')}
                    autoComplete="street-address"
                    value={form.address}
                    data-testid="shop-address"
                    onChange={(e) => set('address', e.target.value)}
                  />
                  {touched && addressBad && (
                    <p className="mt-1 text-xs text-red-600">{t('shop.public.addressRequired')}</p>
                  )}
                </div>
              )}
              {form.fulfilment === 'delivery' && delivery.zones.length > 0 && (
                <div>
                  <select
                    className={fieldClass(zoneBad)}
                    value={form.deliveryZone ?? ''}
                    data-testid="shop-zone"
                    onChange={(e) => set('deliveryZone', e.target.value || undefined)}
                  >
                    <option value="">{t('shop.public.zonePick')}</option>
                    {delivery.zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.name} · {BigInt(z.fee) > 0n ? formatSom(z.fee) : t('shop.public.free')}
                      </option>
                    ))}
                  </select>
                  {touched && zoneBad && (
                    <p className="mt-1 text-xs text-red-600">{t('shop.public.zoneRequired')}</p>
                  )}
                </div>
              )}
              {paymentMethods.length > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-sm font-bold text-slate-900">{t('shop.public.payment')}</h3>
                  <div className="flex flex-wrap gap-2">
                    {paymentMethods.map((m) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={payment === m}
                        data-testid={`shop-pay-${m}`}
                        onClick={() => set('paymentMethod', m)}
                        className={`rounded-xl px-3 py-2 text-sm font-semibold ring-1 ${
                          payment === m
                            ? 'bg-indigo-50 text-indigo-700 ring-2 ring-indigo-500'
                            : 'bg-white text-slate-700 ring-slate-200'
                        }`}
                      >
                        {t(`shop.public.pay.${m}`)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <textarea
                className={fieldClass(false)}
                rows={2}
                placeholder={t('shop.public.note')}
                value={form.note}
                onChange={(e) => set('note', e.target.value)}
              />
              {minAge !== null && (
                <label
                  className={`flex items-start gap-2 rounded-xl p-3 text-sm ${
                    touched && ageBad ? 'bg-red-50 text-red-800' : 'bg-slate-50 text-slate-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-5 w-5"
                    checked={form.ageConfirmed === true}
                    data-testid="shop-age-confirm"
                    onChange={(e) => set('ageConfirmed', e.target.checked)}
                  />
                  {t('shop.public.ageConfirm', { age: String(minAge) })}
                </label>
              )}
            </section>

            <section className="space-y-2 rounded-2xl bg-slate-50 p-4">
              <h3 className="text-sm font-bold text-slate-900">{t('shop.public.summary')}</h3>
              <ul className="space-y-1.5 text-sm">
                {lines.map((l) => (
                  <li key={l.key} className="flex justify-between gap-3 text-slate-600">
                    <span className="min-w-0 truncate">{l.product.name}</span>
                    <span className="shrink-0 tabular-nums">{formatSom(l.total.toString())}</span>
                  </li>
                ))}
                {form.fulfilment === 'delivery' && !zoneBad && (
                  <li
                    className="flex justify-between gap-3 text-slate-600"
                    data-testid="shop-delivery-fee"
                  >
                    <span>{t('shop.public.deliveryFee')}</span>
                    <span className="shrink-0 tabular-nums">
                      {quote.fee > 0n ? formatSom(quote.fee.toString()) : t('shop.public.free')}
                    </span>
                  </li>
                )}
              </ul>
            </section>
          </div>
        )}
      </div>

      {count > 0 && (
        <footer className="space-y-2 border-t border-slate-100 bg-white px-4 py-3 sm:px-5 sm:py-4">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-slate-500">{t('shop.public.total')}</span>
            <span className="text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums">
              {formatSom((total + quote.fee).toString())}
            </span>
          </div>
          {belowMinimum && (
            <p
              className="rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800"
              data-testid="shop-below-minimum"
            >
              {t('shop.public.belowMinimum', { amount: formatSom(quote.minimum.toString()) })}
            </p>
          )}
          {error && (
            <p className="rounded-xl bg-red-50 px-3 py-2 text-sm font-semibold text-red-700">
              {error}
            </p>
          )}
          {step === 'cart' ? (
            <button
              type="button"
              className="h-12 w-full rounded-2xl bg-indigo-600 text-base font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60"
              data-testid="shop-to-checkout"
              disabled={belowMinimum}
              onClick={() => setStep('checkout')}
            >
              {t('shop.public.toCheckout')}
            </button>
          ) : (
            <button
              type="button"
              className="h-12 w-full rounded-2xl bg-indigo-600 text-base font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-60"
              disabled={sending}
              data-testid="shop-place-order"
              onClick={place}
            >
              {sending ? t('shop.public.sending') : t('shop.public.place')}
            </button>
          )}
          <p className="text-center text-xs text-slate-500">{t('shop.public.payHint')}</p>
        </footer>
      )}
    </Sheet>
  );
};
