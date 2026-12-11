import type {
  BookingStatusDto,
  CreatePublicBookingResponseDto,
  PublicBookingInfoDto,
  PublicBookingResponseDto,
  PublicBookingSlotsResponseDto,
} from '@mezon/contracts';
import { type I18nKey, t } from '@mezon/i18n';
import React, { useEffect, useState } from 'react';
import { formatSom } from '../../utils/format.js';
import { ShopIcon } from '../shop/ShopIcon.js';
import { type SavedBooking, addDays, clock, rememberBooking, weekdayOf } from './booking-logic.js';

const SAVED_KEY = 'guzar.bookings';
const WEEKDAYS: readonly I18nKey[] = [
  'admin.booking.wd.0',
  'admin.booking.wd.1',
  'admin.booking.wd.2',
  'admin.booking.wd.3',
  'admin.booking.wd.4',
  'admin.booking.wd.5',
  'admin.booking.wd.6',
];
const statusKey = (s: BookingStatusDto): I18nKey => `admin.booking.status.${s}`;

function loadSaved(): SavedBooking[] {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    return raw ? (JSON.parse(raw) as SavedBooking[]) : [];
  } catch {
    return [];
  }
}
function saveSaved(list: readonly SavedBooking[]): void {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list));
  } catch {
    // Private mode: the link in the address bar still works.
  }
}

const card = 'rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200';

/**
 * Stage 7: the customer books a service on the shop's link `/bron/<slug>` (no login): service,
 * master (if the shop lets them choose), day, free time, name and phone. The booking's own page
 * `/bron/<slug>/<id>?t=` shows its status and lets the customer cancel before the shop's cut-off.
 */
export const PublicBookingPage: React.FC<{
  readonly slug: string;
  readonly bookingId?: string;
  readonly token?: string;
}> = ({ slug, bookingId, token }) => {
  if (bookingId && token) return <BookingStatus slug={slug} id={bookingId} token={token} />;
  return <BookingFlow slug={slug} />;
};

const BookingFlow: React.FC<{ readonly slug: string }> = ({ slug }) => {
  const base = `/api/v1/public/shops/${encodeURIComponent(slug)}`;
  const [info, setInfo] = useState<PublicBookingInfoDto | null>(null);
  const [missing, setMissing] = useState(false);
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [resourceId, setResourceId] = useState<string | null>(null);
  const [date, setDate] = useState<string | null>(null);
  const [slots, setSlots] = useState<PublicBookingSlotsResponseDto['slots'] | null>(null);
  const [start, setStart] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved] = useState(loadSaved);

  useEffect(() => {
    void fetch(`${base}/booking`)
      .then(async (r) => {
        if (!r.ok) {
          setMissing(true);
          return;
        }
        const body = (await r.json()) as PublicBookingInfoDto;
        setInfo(body);
        setDate(body.today);
        if (body.services.length === 1) setServiceId(body.services[0]?.id ?? null);
      })
      .catch(() => setMissing(true));
  }, [base]);

  useEffect(() => {
    if (!serviceId || !date) return;
    setSlots(null);
    setStart(null);
    const q = new URLSearchParams({ serviceId, date });
    if (resourceId) q.set('resourceId', resourceId);
    void fetch(`${base}/booking/slots?${q.toString()}`)
      .then(async (r) => (r.ok ? ((await r.json()) as PublicBookingSlotsResponseDto).slots : []))
      .then(setSlots)
      .catch(() => setSlots([]));
  }, [base, serviceId, resourceId, date]);

  if (missing) {
    return (
      <main
        className="mx-auto max-w-md p-6 text-center text-slate-600"
        data-testid="booking-closed"
      >
        {t('booking.public.closed')}
      </main>
    );
  }
  if (info === null || date === null) {
    return (
      <main className="mx-auto max-w-md p-6 text-center text-slate-500">
        {t('booking.public.loading')}
      </main>
    );
  }
  const service = info.services.find((s) => s.id === serviceId) ?? null;
  const who = service ? info.resources.filter((r) => service.resourceIds.includes(r.id)) : [];
  const days = Array.from({ length: Math.min(info.horizonDays, 14) }, (_, i) =>
    addDays(info.today, i),
  );

  const submit = async () => {
    if (!service || !start) return;
    setSending(true);
    setError(null);
    try {
      const r = await fetch(`${base}/bookings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          serviceId: service.id,
          ...(resourceId ? { resourceId } : {}),
          startMs: start,
          customerName: name,
          customerPhone: phone,
          ...(note.trim() ? { note } : {}),
        }),
      });
      if (r.status === 409) {
        setError(t('booking.public.taken'));
        setSlots((s) => (s ? s.filter((x) => x.startMs !== start) : s));
        setStart(null);
        return;
      }
      if (!r.ok) {
        setError(t('booking.public.failed'));
        return;
      }
      const made = (await r.json()) as CreatePublicBookingResponseDto;
      saveSaved(
        rememberBooking(
          loadSaved(),
          {
            id: made.booking.id,
            path: made.path,
            startsAtMs: made.booking.startsAtMs,
            serviceName: made.booking.serviceName,
          },
          Date.now(),
        ),
      );
      window.location.assign(made.path);
    } catch {
      setError(t('booking.public.failed'));
    } finally {
      setSending(false);
    }
  };

  const chip = (on: boolean) =>
    `rounded-xl px-3 py-2 text-sm ring-1 transition ${on ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50'}`;
  const upcoming = saved.filter((b) => Number(b.startsAtMs) > Date.now());

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 p-4" data-testid="booking-page">
      <header>
        <a className="text-sm text-indigo-700" href={`/s/${slug}`}>
          {info.shopTitle}
        </a>
        <h1 className="text-2xl font-extrabold">{t('booking.public.title')}</h1>
        {info.address && (
          <p className="mt-1 flex items-center gap-1 text-sm text-slate-500">
            <ShopIcon name="pin" className="h-4 w-4" />
            {info.address}
          </p>
        )}
      </header>

      {upcoming.length > 0 && (
        <section className={card}>
          <h2 className="mb-2 text-sm font-bold">{t('booking.public.myBookings')}</h2>
          <ul className="flex flex-col gap-1 text-sm">
            {upcoming.map((b) => (
              <li key={b.id}>
                <a className="text-indigo-700 underline" href={b.path}>
                  {b.serviceName} · {clock(b.startsAtMs)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={card}>
        <h2 className="mb-2 font-bold">{t('booking.public.chooseService')}</h2>
        <div className="flex flex-col gap-2">
          {info.services.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`${chip(s.id === serviceId)} flex items-center justify-between text-left`}
              data-testid={`booking-service-${s.id}`}
              onClick={() => {
                setServiceId(s.id);
                setResourceId(null);
              }}
            >
              <span>
                <span className="block font-semibold">{s.name}</span>
                {s.about && <span className="block text-xs opacity-80">{s.about}</span>}
              </span>
              <span className="shrink-0 text-right text-xs tabular-nums">
                <span className="block font-semibold">{formatSom(s.price)}</span>
                {t('booking.public.min', { n: String(s.durationMin) })}
              </span>
            </button>
          ))}
        </div>
      </section>

      {service && info.chooseResource && who.length > 1 && (
        <section className={card}>
          <h2 className="mb-2 font-bold">{t('booking.public.chooseResource')}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={chip(resourceId === null)}
              onClick={() => setResourceId(null)}
            >
              {t('booking.public.anyResource')}
            </button>
            {who.map((r) => (
              <button
                key={r.id}
                type="button"
                className={chip(resourceId === r.id)}
                onClick={() => setResourceId(r.id)}
              >
                {r.name}
              </button>
            ))}
          </div>
        </section>
      )}

      {service && (
        <section className={card}>
          <h2 className="mb-2 font-bold">{t('booking.public.chooseDay')}</h2>
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
            {days.map((d, i) => (
              <button
                key={d}
                type="button"
                className={`${chip(d === date)} shrink-0 text-center`}
                onClick={() => setDate(d)}
              >
                <span className="block text-xs">
                  {i === 0
                    ? t('booking.public.today')
                    : i === 1
                      ? t('booking.public.tomorrow')
                      : t(WEEKDAYS[weekdayOf(d)] ?? 'admin.booking.wd.0')}
                </span>
                <span className="block font-semibold tabular-nums">
                  {d.slice(8)}.{d.slice(5, 7)}
                </span>
              </button>
            ))}
          </div>
          <h2 className="mb-2 mt-4 font-bold">{t('booking.public.chooseTime')}</h2>
          {slots === null ? (
            <p className="text-sm text-slate-500">{t('booking.public.loading')}</p>
          ) : slots.length === 0 ? (
            <p className="text-sm text-slate-500" data-testid="booking-no-slots">
              {t('booking.public.noSlots')}
            </p>
          ) : (
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
              {slots.map((s) => (
                <button
                  key={s.startMs}
                  type="button"
                  className={`${chip(s.startMs === start)} tabular-nums`}
                  data-testid="booking-slot"
                  onClick={() => setStart(s.startMs)}
                >
                  {clock(s.startMs)}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {service && start && (
        <section className={`${card} flex flex-col gap-2`}>
          <p className="font-semibold">
            {service.name} · {date} {clock(start)}
          </p>
          <input
            className="rounded-xl border border-slate-200 px-3 py-2"
            value={name}
            placeholder={t('booking.public.yourName')}
            aria-label={t('booking.public.yourName')}
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="rounded-xl border border-slate-200 px-3 py-2"
            value={phone}
            inputMode="tel"
            placeholder={t('booking.public.yourPhone')}
            aria-label={t('booking.public.yourPhone')}
            autoComplete="tel"
            onChange={(e) => setPhone(e.target.value)}
          />
          <input
            className="rounded-xl border border-slate-200 px-3 py-2"
            value={note}
            placeholder={t('booking.public.note')}
            aria-label={t('booking.public.note')}
            onChange={(e) => setNote(e.target.value)}
          />
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button
            type="button"
            className="h-12 rounded-2xl bg-indigo-600 font-semibold text-white disabled:opacity-50"
            disabled={sending || name.trim().length < 2 || phone.replace(/\D/g, '').length < 9}
            data-testid="booking-submit"
            onClick={() => void submit()}
          >
            {sending ? t('booking.public.sending') : t('booking.public.confirm')}
          </button>
        </section>
      )}
      {error && !start && <p className="text-sm text-red-700">{error}</p>}
    </main>
  );
};

const BookingStatus: React.FC<{
  readonly slug: string;
  readonly id: string;
  readonly token: string;
}> = ({ slug, id, token }) => {
  const url = `/api/v1/public/shops/${encodeURIComponent(slug)}/bookings/${encodeURIComponent(id)}`;
  const q = `?t=${encodeURIComponent(token)}`;
  const [view, setView] = useState<PublicBookingResponseDto | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetch(`${url}${q}`)
      .then(async (r) => {
        if (!r.ok) {
          setMissing(true);
          return;
        }
        setView((await r.json()) as PublicBookingResponseDto);
      })
      .catch(() => setMissing(true));
  }, [url, q]);

  const cancel = async () => {
    setError(null);
    const r = await fetch(`${url}/cancel${q}`, { method: 'POST' }).catch(() => null);
    if (r?.ok) {
      setView((await r.json()) as PublicBookingResponseDto);
      return;
    }
    setError(r?.status === 409 ? t('booking.public.tooLate') : t('booking.public.failed'));
  };

  if (missing) {
    return (
      <main className="mx-auto max-w-md p-6 text-center text-slate-600">
        {t('booking.public.notFound')}
      </main>
    );
  }
  if (view === null) {
    return (
      <main className="mx-auto max-w-md p-6 text-center text-slate-500">
        {t('booking.public.loading')}
      </main>
    );
  }
  const b = view.booking;
  const date = new Date(Number(b.startsAtMs) + 5 * 3_600_000).toISOString().slice(0, 10);
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-4" data-testid="booking-status">
      <header>
        <p className="text-sm text-slate-500">{view.shopTitle}</p>
        <h1 className="text-2xl font-extrabold">
          {b.status === 'cancelled'
            ? t('booking.public.cancelled')
            : b.status === 'new'
              ? t('booking.public.pending')
              : t('booking.public.done')}
        </h1>
      </header>
      <section className={card}>
        <p className="text-3xl font-extrabold tabular-nums">
          {clock(b.startsAtMs)}
          <span className="ml-2 text-base font-semibold text-slate-500">{date}</span>
        </p>
        <p className="mt-1 font-semibold">{b.serviceName}</p>
        <p className="text-sm text-slate-600">{b.resourceName}</p>
        <p className="mt-2 text-sm">
          {t(statusKey(b.status))} · {formatSom(b.price)} · №{b.bookingNo}
        </p>
      </section>
      {b.status !== 'cancelled' && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {t('booking.public.keepLink')}
        </p>
      )}
      {view.canCancel && (
        <button
          type="button"
          className="h-11 rounded-xl text-sm font-semibold text-red-700 ring-1 ring-red-200"
          data-testid="booking-cancel"
          onClick={() => void cancel()}
        >
          {t('booking.public.cancel')}
        </button>
      )}
      {!view.canCancel && (b.status === 'new' || b.status === 'confirmed') && (
        <p className="text-sm text-slate-500">{t('booking.public.tooLate')}</p>
      )}
      {error && <p className="text-sm text-red-700">{error}</p>}
      {view.shopPhone && (
        <a className="text-sm text-indigo-700" href={`tel:${view.shopPhone}`}>
          {t('booking.public.call', { phone: view.shopPhone })}
        </a>
      )}
      <a className="text-sm text-indigo-700" href={`/bron/${slug}`}>
        {t('booking.public.again')}
      </a>
    </main>
  );
};
