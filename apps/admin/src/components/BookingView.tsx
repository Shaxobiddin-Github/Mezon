import type {
  BookingDto,
  BookingResourceDto,
  BookingServiceDto,
  BookingStatusDto,
} from '@mezon/contracts';
import { type I18nKey, t } from '@mezon/i18n';
import React, { useCallback, useEffect, useState } from 'react';
import { AdminApiError, adminApi } from '../api-client.js';
import { describeApiError, formatSom, parseSomToTiyin } from '../utils/format.js';
import {
  DAY_MS,
  NEXT_STATUSES,
  addDays,
  byResource,
  clock,
  dateOf,
  dayHoursText,
  dayStartMs,
  parseDates,
  parseDayHours,
  parseTime,
} from './booking/booking-logic.js';

const input = 'rounded-lg border border-slate-200 px-2 py-1.5 text-sm';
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
const actionKey = (s: BookingStatusDto): I18nKey => `admin.booking.action.${s}`;

/** A booking error as staff should read it. */
function bookingError(err: unknown): string {
  if (err instanceof AdminApiError && err.status === 409) {
    return /shop|page/i.test(err.message)
      ? t('admin.booking.shopRequired')
      : t('admin.booking.taken');
  }
  if (err instanceof AdminApiError && err.status === 400) return t('admin.booking.outside');
  return describeApiError(err);
}

/**
 * Stage 7: services and booking in the cabinet. The day's schedule by master (or place) with one
 * tap to confirm / done / no-show / cancel, a phone booking form, and the setup: masters and
 * places with their week and days off, services with duration, buffer, price and who does them.
 * The rules (step, lead time, cut-off, auto confirm) are in Settings.
 */
export const BookingView: React.FC = () => {
  const [date, setDate] = useState(() => dateOf(Date.now()));
  const [services, setServices] = useState<BookingServiceDto[]>([]);
  const [resources, setResources] = useState<BookingResourceDto[]>([]);
  const [bookings, setBookings] = useState<BookingDto[]>([]);
  const [slug, setSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSetup = useCallback(async () => {
    try {
      const s = await adminApi.getBookingSetup();
      setServices(s.services);
      setResources(s.resources);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, []);
  const loadDay = useCallback(async () => {
    try {
      const from = dayStartMs(date);
      setBookings((await adminApi.getBookings(from, from + DAY_MS)).bookings);
      setError(null);
    } catch (err) {
      setError(describeApiError(err));
    }
  }, [date]);

  useEffect(() => {
    void loadSetup();
    void adminApi
      .getShop()
      .then((r) => setSlug(r.shop?.slug ?? null))
      .catch(() => undefined);
  }, [loadSetup]);
  useEffect(() => {
    void loadDay();
    const timer = setInterval(() => void loadDay(), 30_000);
    return () => clearInterval(timer);
  }, [loadDay]);

  const move = async (id: string, status: BookingStatusDto) => {
    try {
      await adminApi.setBookingStatus(id, status);
      await loadDay();
    } catch (err) {
      setError(bookingError(err));
    }
  };

  const grouped = byResource(bookings);
  const columns = [
    ...resources.filter((r) => r.isActive || grouped.has(r.id)),
    ...[...grouped.keys()]
      .filter((id) => !resources.some((r) => r.id === id))
      .map((id) => ({ id, name: grouped.get(id)?.[0]?.resourceName ?? id })),
  ];
  const link = slug ? `${window.location.origin}/bron/${slug}` : null;

  return (
    <div className="flex flex-col gap-6" data-testid="booking-view">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold">{t('admin.booking.title')}</h1>
          <p className="text-sm text-slate-500">{t('admin.booking.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn btn-soft"
            aria-label={t('admin.booking.prevDay')}
            onClick={() => setDate(addDays(date, -1))}
          >
            ‹
          </button>
          <input
            type="date"
            className={input}
            value={date}
            aria-label={t('admin.booking.day')}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-soft"
            aria-label={t('admin.booking.nextDay')}
            onClick={() => setDate(addDays(date, 1))}
          >
            ›
          </button>
          <button
            type="button"
            className="btn btn-soft"
            onClick={() => setDate(dateOf(Date.now()))}
          >
            {t('admin.booking.today')}
          </button>
        </div>
      </header>
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {link && services.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 rounded-xl bg-indigo-50 px-3 py-2 text-sm text-indigo-900">
          {t('admin.booking.link')}
          <a className="font-semibold underline" href={link} target="_blank" rel="noreferrer">
            {link}
          </a>
          <button
            type="button"
            className="btn btn-soft h-8 text-xs"
            onClick={() => void navigator.clipboard?.writeText(link).catch(() => undefined)}
          >
            {t('admin.booking.copy')}
          </button>
        </p>
      )}

      {resources.length === 0 || services.length === 0 ? (
        <p className="rounded-xl bg-white p-6 text-center text-slate-500 ring-1 ring-slate-200">
          {t('admin.booking.noSetup')}
        </p>
      ) : bookings.length === 0 ? (
        <p className="rounded-xl bg-white p-6 text-center text-slate-500 ring-1 ring-slate-200">
          {t('admin.booking.empty')}
        </p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {columns
            .filter((c) => grouped.has(c.id))
            .map((c) => (
              <section key={c.id} className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
                <h2 className="mb-2 font-bold">{c.name}</h2>
                <ul className="flex flex-col gap-2">
                  {(grouped.get(c.id) ?? []).map((b) => (
                    <li
                      key={b.id}
                      className={`rounded-xl p-3 ring-1 ${b.status === 'cancelled' ? 'opacity-50 ring-slate-100' : b.status === 'new' ? 'ring-amber-300' : 'ring-slate-200'}`}
                      data-testid={`booking-${b.bookingNo}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-lg font-extrabold tabular-nums">
                          {clock(b.startsAtMs)}–{clock(b.endsAtMs)}
                        </span>
                        <span className="text-xs font-semibold text-slate-500">
                          {t(statusKey(b.status))}
                        </span>
                      </div>
                      <p className="text-sm font-semibold">{b.serviceName}</p>
                      <p className="text-sm">
                        {b.customerName} ·{' '}
                        <a className="text-indigo-700" href={`tel:${b.customerPhone}`}>
                          {b.customerPhone}
                        </a>
                      </p>
                      {b.note && <p className="text-sm text-slate-500">«{b.note}»</p>}
                      <p className="text-xs text-slate-500">
                        №{b.bookingNo} · {formatSom(b.price)} ·{' '}
                        {b.channel === 'online'
                          ? t('admin.booking.channel.online')
                          : t('admin.booking.channel.cabinet')}
                      </p>
                      {NEXT_STATUSES[b.status].length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {NEXT_STATUSES[b.status].map((s) => (
                            <button
                              key={s}
                              type="button"
                              className={`btn h-8 text-xs ${s === 'cancelled' || s === 'no_show' ? 'btn-soft' : 'btn-primary'}`}
                              onClick={() => void move(b.id, s)}
                            >
                              {t(actionKey(s))}
                            </button>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
        </div>
      )}

      {services.length > 0 && resources.length > 0 && (
        <NewBookingForm
          date={date}
          services={services.filter((s) => s.isActive)}
          resources={resources.filter((r) => r.isActive)}
          onCreated={() => void loadDay()}
        />
      )}

      <section className="flex flex-col gap-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
        <h2 className="text-lg font-bold">{t('admin.booking.resources')}</h2>
        {resources.map((r) => (
          <ResourceEditor key={r.id} resource={r} onSaved={() => void loadSetup()} />
        ))}
        <ResourceEditor resource={null} onSaved={() => void loadSetup()} />
      </section>

      <section className="flex flex-col gap-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
        <h2 className="text-lg font-bold">{t('admin.booking.services')}</h2>
        {services.map((s) => (
          <ServiceEditor
            key={s.id}
            service={s}
            resources={resources}
            onSaved={() => void loadSetup()}
          />
        ))}
        <ServiceEditor service={null} resources={resources} onSaved={() => void loadSetup()} />
      </section>
    </div>
  );
};

const NewBookingForm: React.FC<{
  readonly date: string;
  readonly services: readonly BookingServiceDto[];
  readonly resources: readonly BookingResourceDto[];
  readonly onCreated: () => void;
}> = ({ date, services, resources, onCreated }) => {
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const [resourceId, setResourceId] = useState('');
  const [time, setTime] = useState('10:00');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [force, setForce] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const service = services.find((s) => s.id === serviceId) ?? services[0];
  const who = resources.filter(
    (r) => !service || service.resourceIds.length === 0 || service.resourceIds.includes(r.id),
  );

  const submit = async () => {
    const min = parseTime(time);
    if (!service || min === null) {
      setMsg({ ok: false, text: t('admin.booking.outside') });
      return;
    }
    try {
      await adminApi.createBooking({
        serviceId: service.id,
        ...(resourceId ? { resourceId } : {}),
        startMs: String(dayStartMs(date) + min * 60_000),
        customerName: name,
        customerPhone: phone,
        ...(note.trim() ? { note } : {}),
        ...(force ? { force: true } : {}),
      });
      setMsg({ ok: true, text: t('admin.booking.created') });
      setName('');
      setPhone('');
      setNote('');
      setForce(false);
      onCreated();
    } catch (err) {
      setMsg({ ok: false, text: bookingError(err) });
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
      <h2 className="text-lg font-bold">{t('admin.booking.newTitle', { date })}</h2>
      <div className="grid gap-2 sm:grid-cols-3">
        <select
          className={input}
          value={service?.id ?? ''}
          aria-label={t('admin.booking.service')}
          onChange={(e) => setServiceId(e.target.value)}
        >
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {s.durationMin} {t('admin.booking.min')}
            </option>
          ))}
        </select>
        <select
          className={input}
          value={resourceId}
          aria-label={t('admin.booking.resource')}
          onChange={(e) => setResourceId(e.target.value)}
        >
          <option value="">{t('admin.booking.anyResource')}</option>
          {who.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <input
          type="time"
          className={input}
          value={time}
          aria-label={t('admin.booking.time')}
          onChange={(e) => setTime(e.target.value)}
        />
        <input
          className={input}
          value={name}
          placeholder={t('admin.booking.name')}
          aria-label={t('admin.booking.name')}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className={input}
          value={phone}
          inputMode="tel"
          placeholder={t('admin.booking.phone')}
          aria-label={t('admin.booking.phone')}
          onChange={(e) => setPhone(e.target.value)}
        />
        <input
          className={input}
          value={note}
          placeholder={t('admin.booking.note')}
          aria-label={t('admin.booking.note')}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
        {t('admin.booking.force')}
      </label>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className="btn btn-primary"
          disabled={name.trim().length < 2 || phone.trim().length < 9}
          onClick={() => void submit()}
        >
          {t('admin.booking.create')}
        </button>
        {msg && (
          <span className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>
            {msg.text}
          </span>
        )}
      </div>
    </section>
  );
};

const EMPTY_WEEK = [
  '09:00-18:00',
  '09:00-18:00',
  '09:00-18:00',
  '09:00-18:00',
  '09:00-18:00',
  '',
  '',
];

const ResourceEditor: React.FC<{
  readonly resource: BookingResourceDto | null;
  readonly onSaved: () => void;
}> = ({ resource, onSaved }) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(resource?.name ?? '');
  const [kind, setKind] = useState<'staff' | 'place'>(resource?.kind ?? 'staff');
  const [capacity, setCapacity] = useState(String(resource?.capacity ?? 1));
  const [week, setWeek] = useState<string[]>(
    resource ? resource.weeklyHours.map(dayHoursText) : [...EMPTY_WEEK],
  );
  const [daysOff, setDaysOff] = useState(resource?.daysOff.join(', ') ?? '');
  const [active, setActive] = useState(resource?.isActive ?? true);
  const [msg, setMsg] = useState<string | null>(null);

  if (!open) {
    return resource === null ? (
      <button type="button" className="btn btn-soft w-fit" onClick={() => setOpen(true)}>
        + {t('admin.booking.addResource')}
      </button>
    ) : (
      <button
        type="button"
        className="flex items-center justify-between rounded-xl px-3 py-2 text-left ring-1 ring-slate-200 hover:bg-slate-50"
        onClick={() => setOpen(true)}
      >
        <span className={`font-semibold ${resource.isActive ? '' : 'text-slate-400 line-through'}`}>
          {resource.name}
        </span>
        <span className="text-xs text-slate-500">
          {t(resource.kind === 'staff' ? 'admin.booking.kind.staff' : 'admin.booking.kind.place')}
          {resource.capacity > 1 ? ` · ${resource.capacity}` : ''}
        </span>
      </button>
    );
  }

  const save = async () => {
    const hours = week.map(parseDayHours);
    const bad = hours.findIndex((h) => h === null);
    if (bad >= 0) {
      setMsg(t('admin.booking.invalidHours', { day: t(WEEKDAYS[bad] ?? 'admin.booking.wd.0') }));
      return;
    }
    const dates = parseDates(daysOff);
    if (dates === null) {
      setMsg(t('admin.booking.invalidDates'));
      return;
    }
    try {
      await adminApi.saveBookingResource({
        ...(resource ? { id: resource.id } : {}),
        name,
        kind,
        capacity: Math.max(1, Number(capacity) || 1),
        weeklyHours: hours.map((h) => h ?? []),
        daysOff: dates,
        isActive: active,
        sortOrder: resource?.sortOrder ?? 0,
      });
      setMsg(null);
      setOpen(false);
      onSaved();
    } catch (err) {
      setMsg(bookingError(err));
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-indigo-200">
      <div className="grid gap-2 sm:grid-cols-3">
        <input
          className={input}
          value={name}
          placeholder={t('admin.booking.resourceName')}
          aria-label={t('admin.booking.resourceName')}
          onChange={(e) => setName(e.target.value)}
        />
        <select
          className={input}
          value={kind}
          aria-label={t('admin.booking.kind')}
          onChange={(e) => setKind(e.target.value === 'place' ? 'place' : 'staff')}
        >
          <option value="staff">{t('admin.booking.kind.staff')}</option>
          <option value="place">{t('admin.booking.kind.place')}</option>
        </select>
        <label className="flex items-center gap-2 text-sm">
          {t('admin.booking.capacity')}
          <input
            className={`${input} w-20`}
            inputMode="numeric"
            value={capacity}
            onChange={(e) => setCapacity(e.target.value.replace(/\D/g, ''))}
          />
        </label>
      </div>
      <p className="text-xs text-slate-500">{t('admin.booking.hoursHint')}</p>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {WEEKDAYS.map((wd, i) => (
          <label key={wd} className="flex items-center gap-2 text-sm">
            <span className="w-8 font-semibold">{t(wd)}</span>
            <input
              className={`${input} flex-1`}
              value={week[i] ?? ''}
              placeholder={t('admin.booking.dayOff')}
              onChange={(e) => setWeek(week.map((d, j) => (j === i ? e.target.value : d)))}
            />
          </label>
        ))}
      </div>
      <label className="flex flex-col gap-1 text-sm">
        {t('admin.booking.daysOff')}
        <input
          className={input}
          value={daysOff}
          placeholder={t('admin.booking.daysOffHint')}
          onChange={(e) => setDaysOff(e.target.value)}
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        {t('admin.booking.active')}
      </label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={name.trim() === ''}
          onClick={() => void save()}
        >
          {t('admin.booking.save')}
        </button>
        <button type="button" className="btn btn-soft" onClick={() => setOpen(false)}>
          {t('admin.booking.close')}
        </button>
        {msg && <span className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
};

const ServiceEditor: React.FC<{
  readonly service: BookingServiceDto | null;
  readonly resources: readonly BookingResourceDto[];
  readonly onSaved: () => void;
}> = ({ service, resources, onSaved }) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(service?.name ?? '');
  const [about, setAbout] = useState(service?.about ?? '');
  const [duration, setDuration] = useState(String(service?.durationMin ?? 30));
  const [buffer, setBuffer] = useState(String(service?.bufferMin ?? 0));
  const [price, setPrice] = useState(service ? (BigInt(service.price) / 100n).toString() : '');
  const [who, setWho] = useState<string[]>(service ? [...service.resourceIds] : []);
  const [active, setActive] = useState(service?.isActive ?? true);
  const [msg, setMsg] = useState<string | null>(null);

  if (!open) {
    return service === null ? (
      <button type="button" className="btn btn-soft w-fit" onClick={() => setOpen(true)}>
        + {t('admin.booking.addService')}
      </button>
    ) : (
      <button
        type="button"
        className="flex items-center justify-between rounded-xl px-3 py-2 text-left ring-1 ring-slate-200 hover:bg-slate-50"
        onClick={() => setOpen(true)}
      >
        <span className={`font-semibold ${service.isActive ? '' : 'text-slate-400 line-through'}`}>
          {service.name}
        </span>
        <span className="text-xs text-slate-500 tabular-nums">
          {service.durationMin} {t('admin.booking.min')} · {formatSom(service.price)}
        </span>
      </button>
    );
  }

  const save = async () => {
    const tiyin = parseSomToTiyin(price === '' ? '0' : price);
    if (tiyin === null) {
      setMsg(t('admin.booking.invalidPrice'));
      return;
    }
    try {
      await adminApi.saveBookingService({
        ...(service ? { id: service.id } : {}),
        name,
        ...(about.trim() ? { about } : {}),
        durationMin: Math.min(1440, Math.max(5, Number(duration) || 30)),
        bufferMin: Math.min(600, Number(buffer) || 0),
        price: tiyin,
        resourceIds: who,
        isActive: active,
        sortOrder: service?.sortOrder ?? 0,
      });
      setMsg(null);
      setOpen(false);
      onSaved();
    } catch (err) {
      setMsg(bookingError(err));
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-indigo-200">
      <div className="grid gap-2 sm:grid-cols-2">
        <input
          className={input}
          value={name}
          placeholder={t('admin.booking.serviceName')}
          aria-label={t('admin.booking.serviceName')}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className={input}
          value={about}
          placeholder={t('admin.booking.about')}
          aria-label={t('admin.booking.about')}
          onChange={(e) => setAbout(e.target.value)}
        />
        <label className="flex items-center gap-2 text-sm">
          {t('admin.booking.duration')}
          <input
            className={`${input} w-20`}
            inputMode="numeric"
            value={duration}
            onChange={(e) => setDuration(e.target.value.replace(/\D/g, ''))}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t('admin.booking.buffer')}
          <input
            className={`${input} w-20`}
            inputMode="numeric"
            value={buffer}
            onChange={(e) => setBuffer(e.target.value.replace(/\D/g, ''))}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t('admin.booking.price')}
          <input
            className={`${input} w-32`}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>
      </div>
      <fieldset className="flex flex-wrap items-center gap-2 text-sm">
        <legend className="mb-1 text-sm font-semibold">{t('admin.booking.who')}</legend>
        <span className="text-xs text-slate-500">{t('admin.booking.whoHint')}</span>
        {resources.map((r) => (
          <label
            key={r.id}
            className="flex items-center gap-1 rounded-full px-2 py-1 ring-1 ring-slate-200"
          >
            <input
              type="checkbox"
              checked={who.includes(r.id)}
              onChange={(e) =>
                setWho(e.target.checked ? [...who, r.id] : who.filter((x) => x !== r.id))
              }
            />
            {r.name}
          </label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        {t('admin.booking.active')}
      </label>
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={name.trim() === ''}
          onClick={() => void save()}
        >
          {t('admin.booking.save')}
        </button>
        <button type="button" className="btn btn-soft" onClick={() => setOpen(false)}>
          {t('admin.booking.close')}
        </button>
        {msg && <span className="text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
};
