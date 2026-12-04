import React, { useCallback, useEffect, useState } from 'react';
import { type I18nKey, t } from '@mezon/i18n';
import { useLocaleStore } from '../state/locale.js';
import {
  PlatformApiError,
  type PlatformTicket,
  type PlatformTicketCatalog,
  type PlatformTicketEvent,
  type PlatformTicketQuery,
  platformApi,
} from './api.js';
import { describePlatformError, formatMs, label } from './shared.js';

const TICKET_ERRORS: Readonly<Record<string, I18nKey>> = {
  TICKETS_OFF: 'platform.tickets.error.off',
  TICKET_NOT_FOUND: 'platform.error.notFound',
  TICKET_CLOSED: 'platform.tickets.error.closed',
  TICKET_STATUS_UNKNOWN: 'platform.tickets.error.status',
  ASSIGNEE_UNKNOWN: 'platform.tickets.error.assignee',
};

/** The setting that switches the module on; shown as it is written in the settings screen. */
const ENABLED_SETTING = 'support.tickets.enabled';

function describeTicketError(err: unknown): string {
  if (err instanceof PlatformApiError && err.code !== null) {
    const key = TICKET_ERRORS[err.code];
    if (key) return t(key, { key: ENABLED_SETTING });
  }
  return describePlatformError(err);
}

type Titled = { readonly key: string; readonly titleUz: string; readonly titleRu: string };

/** Types and statuses are settings, so their names come from the server in two languages. */
function useTitles(catalog: PlatformTicketCatalog | null) {
  const locale = useLocaleStore((s) => s.locale);
  const pick = (list: readonly Titled[] | undefined, key: string) => {
    const found = list?.find((item) => item.key === key);
    if (!found) return key;
    return locale === 'ru' ? found.titleRu : found.titleUz;
  };
  return {
    type: (key: string) => pick(catalog?.types, key),
    status: (key: string) => pick(catalog?.statuses, key),
  };
}

const CATEGORY_TONE: Readonly<Record<PlatformTicket['statusCategory'], string>> = {
  open: 'bg-indigo-50 text-indigo-700',
  waiting: 'bg-amber-50 text-amber-700',
  closed: 'bg-slate-100 text-slate-500',
};

const Badge: React.FC<{ readonly tone: string; readonly children: React.ReactNode }> = ({
  tone,
  children,
}) => (
  <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>
    {children}
  </span>
);

/** Which deadline matters now, and whether it has passed. */
function slaView(ticket: PlatformTicket): { readonly text: string; readonly late: boolean } | null {
  const sla = ticket.sla;
  if (ticket.statusCategory === 'closed') {
    const late = sla.firstResponseBreached || sla.resolveBreached;
    return late ? { text: t('platform.tickets.sla.wasLate'), late: true } : null;
  }
  if (sla.paused) return { text: t('platform.tickets.sla.paused'), late: false };
  if (sla.firstRespondedAtMs === null && sla.firstResponseDueMs !== null) {
    return {
      text: t('platform.tickets.sla.firstResponse', { time: formatMs(sla.firstResponseDueMs) }),
      late: sla.firstResponseBreached,
    };
  }
  if (sla.resolveDueMs !== null) {
    return {
      text: t('platform.tickets.sla.resolve', { time: formatMs(sla.resolveDueMs) }),
      late: sla.resolveBreached,
    };
  }
  return null;
}

const Sla: React.FC<{ readonly ticket: PlatformTicket }> = ({ ticket }) => {
  const view = slaView(ticket);
  if (!view) return null;
  return (
    <span className={`text-xs ${view.late ? 'font-semibold text-red-700' : 'text-slate-500'}`}>
      {view.late ? `${t('platform.tickets.sla.late')} · ${view.text}` : view.text}
    </span>
  );
};

const requesterText = (ticket: PlatformTicket) =>
  [
    ticket.requester.name ?? '—',
    label('platform.tickets.requester', ticket.requester.kind),
    ticket.requester.phone,
  ]
    .filter((part) => part !== null && part !== '')
    .join(' · ');

const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

function eventTitle(event: PlatformTicketEvent, status: (key: string) => string): string {
  const who = event.actorName ?? label('platform.tickets.actor', event.actorKind);
  if (event.kind === 'status') {
    const to = typeof event.meta.to === 'string' ? status(event.meta.to) : '';
    return t('platform.tickets.event.status', { who, status: to });
  }
  if (event.kind === 'assigned') {
    const name = typeof event.meta.toName === 'string' ? event.meta.toName : null;
    return name === null
      ? t('platform.tickets.event.unassigned', { who })
      : t('platform.tickets.event.assigned', { who, name });
  }
  if (event.kind === 'created') return t('platform.tickets.event.created', { who });
  return who;
}

type TicketResult = Promise<{ ticket: PlatformTicket }>;

/** One ticket: who asked, the deadlines, everything said and done, and the operator's actions. */
const TicketCard: React.FC<{
  readonly id: string;
  readonly catalog: PlatformTicketCatalog | null;
  readonly onBack: () => void;
}> = ({ id, catalog, onBack }) => {
  const titles = useTitles(catalog);
  const [ticket, setTicket] = useState<PlatformTicket | null>(null);
  const [events, setEvents] = useState<PlatformTicketEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [internal, setInternal] = useState(false);
  const [nextStatus, setNextStatus] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await platformApi.getTicket(id);
      setTicket(data.ticket);
      setEvents(data.events);
    } catch (err) {
      setError(describeTicketError(err));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = (action: () => TicketResult, after?: () => void) => {
    setBusy(true);
    setError(null);
    action()
      .then(() => {
        after?.();
        return load();
      })
      .catch((err: unknown) => setError(describeTicketError(err)))
      .finally(() => setBusy(false));
  };

  const back = (
    <button type="button" className="text-sm font-semibold text-indigo-700" onClick={onBack}>
      {t('platform.tickets.back')}
    </button>
  );
  if (!ticket) {
    return (
      <div className="space-y-4">
        {back}
        {error !== null && <p className="text-sm text-red-600">{error}</p>}
      </div>
    );
  }
  const closed = ticket.statusCategory === 'closed';
  const trimmed = text.trim();

  return (
    <div className="space-y-4">
      {back}
      <section className="card space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm text-slate-500">{ticket.code}</span>
          <Badge tone={CATEGORY_TONE[ticket.statusCategory]}>
            {titles.status(ticket.statusKey)}
          </Badge>
          <Badge tone="bg-slate-100 text-slate-600">{titles.type(ticket.typeKey)}</Badge>
          <Sla ticket={ticket} />
        </div>
        <h1 className="text-xl font-bold text-slate-900">{ticket.title}</h1>
        <p className="text-sm text-slate-600">{requesterText(ticket)}</p>
        <p className="text-xs text-slate-500">
          {t('platform.tickets.opened', { time: formatMs(ticket.createdAtMs) })}
          {' · '}
          {ticket.assignee === null
            ? t('platform.tickets.unassigned')
            : t('platform.tickets.assignedTo', { name: ticket.assignee.name ?? '—' })}
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            className="btn btn-outline"
            onClick={() => run(() => platformApi.assignTicket(id, 'me'))}
          >
            {t('platform.tickets.takeIt')}
          </button>
          {ticket.assignee !== null && (
            <button
              type="button"
              disabled={busy}
              className="btn btn-outline"
              onClick={() => run(() => platformApi.assignTicket(id, 'none'))}
            >
              {t('platform.tickets.release')}
            </button>
          )}
        </div>
      </section>

      {error !== null && (
        <p role="alert" className="card border-red-300 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <section className="card divide-y divide-slate-100">
        <h2 className="px-4 py-3 font-semibold text-slate-900">{t('platform.tickets.journal')}</h2>
        {events.map((event) => {
          const note = event.visibility === 'internal';
          return (
            <div key={event.id} className={`px-4 py-3 ${note ? 'bg-amber-50' : ''}`}>
              <p className="text-xs text-slate-500">
                <span className="font-semibold text-slate-700">
                  {eventTitle(event, titles.status)}
                </span>
                {' · '}
                {formatMs(event.atMs)}
                {note && ` · ${t('platform.tickets.internalNote')}`}
              </p>
              {event.text !== null && event.text !== '' && (
                <p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{event.text}</p>
              )}
              {event.attachments.length !== 0 && (
                <p className="mt-1 text-xs text-slate-500">
                  {t('platform.tickets.attachments', {
                    names: event.attachments.map((a) => a.name ?? a.ref).join(', '),
                  })}
                </p>
              )}
            </div>
          );
        })}
      </section>

      <section className="card space-y-3 p-4">
        <h2 className="font-semibold text-slate-900">{t('platform.tickets.reply')}</h2>
        <textarea
          className={input}
          rows={4}
          maxLength={4000}
          aria-label={t('platform.tickets.reply')}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2 text-slate-700">
            <input
              type="checkbox"
              checked={internal}
              onChange={(e) => setInternal(e.target.checked)}
            />
            {t('platform.tickets.internalHint')}
          </label>
          <select
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            aria-label={t('platform.tickets.statusAfter')}
            value={nextStatus}
            onChange={(e) => setNextStatus(e.target.value)}
          >
            <option value="">{t('platform.tickets.statusKeep')}</option>
            {(catalog?.statuses ?? []).map((s) => (
              <option key={s.key} value={s.key}>
                {titles.status(s.key)}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy || trimmed.length === 0}
            className="btn btn-primary"
            onClick={() =>
              run(
                () =>
                  platformApi.replyTicket(id, {
                    text: trimmed,
                    internal,
                    ...(nextStatus !== '' ? { statusKey: nextStatus } : {}),
                  }),
                () => {
                  setText('');
                  setInternal(false);
                  setNextStatus('');
                },
              )
            }
          >
            {t(internal ? 'platform.tickets.saveNote' : 'platform.tickets.send')}
          </button>
          <button
            type="button"
            disabled={busy || nextStatus === '' || nextStatus === ticket.statusKey}
            className="btn btn-outline"
            onClick={() =>
              run(
                () => platformApi.setTicketStatus(id, nextStatus, trimmed || undefined),
                () => {
                  setText('');
                  setNextStatus('');
                },
              )
            }
          >
            {t('platform.tickets.statusOnly')}
          </button>
        </div>
        {closed && <p className="text-xs text-slate-500">{t('platform.tickets.closedHint')}</p>}
      </section>
    </div>
  );
};

type Category = 'open' | 'waiting' | 'closed' | 'all';
type Owner = 'all' | 'me' | 'none';

const CATEGORIES: ReadonlyArray<{ readonly id: Category; readonly label: I18nKey }> = [
  { id: 'open', label: 'platform.tickets.category.open' },
  { id: 'waiting', label: 'platform.tickets.category.waiting' },
  { id: 'closed', label: 'platform.tickets.category.closed' },
  { id: 'all', label: 'platform.tickets.category.all' },
];
const OWNERS: ReadonlyArray<{ readonly id: Owner; readonly label: I18nKey }> = [
  { id: 'all', label: 'platform.tickets.owner.all' },
  { id: 'me', label: 'platform.tickets.owner.me' },
  { id: 'none', label: 'platform.tickets.owner.none' },
];

const chip = (active: boolean) =>
  `rounded-lg px-3 py-1.5 text-sm font-semibold ${
    active ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'
  }`;

/** The ticket desk: the queue with its filters, and one ticket opened from it. */
export const PlatformTicketsView: React.FC = () => {
  const [catalog, setCatalog] = useState<PlatformTicketCatalog | null>(null);
  const titles = useTitles(catalog);
  const [category, setCategory] = useState<Category>('open');
  const [owner, setOwner] = useState<Owner>('all');
  const [overdue, setOverdue] = useState(false);
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState('');
  const [rows, setRows] = useState<PlatformTicket[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(
    async (before?: number) => {
      setError(null);
      const query: PlatformTicketQuery = {
        ...(category !== 'all' ? { category } : {}),
        ...(owner !== 'all' ? { assignee: owner } : {}),
        ...(overdue ? { overdue: true } : {}),
        ...(applied.length >= 3 ? { search: applied } : {}),
        ...(before !== undefined ? { before } : {}),
      };
      try {
        const page = await platformApi.listTickets(query);
        setRows((old) => (before === undefined ? page.tickets : [...old, ...page.tickets]));
        setNextBefore(page.nextBefore);
      } catch (err) {
        setRows([]);
        setNextBefore(null);
        setError(describeTicketError(err));
      }
    },
    [category, owner, overdue, applied],
  );

  useEffect(() => {
    platformApi
      .getTicketCatalog()
      .then(setCatalog)
      .catch(() => setCatalog(null));
  }, []);

  useEffect(() => {
    if (openId === null) void load();
  }, [load, openId]);

  if (openId !== null) {
    return <TicketCard id={openId} catalog={catalog} onBack={() => setOpenId(null)} />;
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold text-slate-900">{t('platform.tickets.title')}</h1>
      <div className="flex flex-wrap items-center gap-2">
        {CATEGORIES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={chip(category === item.id)}
            onClick={() => setCategory(item.id)}
          >
            {t(item.label)}
          </button>
        ))}
        <span className="mx-1 h-6 w-px bg-slate-200" />
        {OWNERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={chip(owner === item.id)}
            onClick={() => setOwner(item.id)}
          >
            {t(item.label)}
          </button>
        ))}
        <label className="ml-1 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />
          {t('platform.tickets.onlyOverdue')}
        </label>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(search.trim());
        }}
      >
        <input
          className={`${input} max-w-sm`}
          aria-label={t('platform.tickets.searchHint')}
          placeholder={t('platform.tickets.searchHint')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button type="submit" className="btn btn-outline">
          {t('platform.search')}
        </button>
      </form>
      {error !== null && (
        <p role="alert" className="card border-red-300 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="card divide-y divide-slate-100">
        {rows.length === 0 && error === null && (
          <p className="p-4 text-sm text-slate-400">{t('platform.empty')}</p>
        )}
        {rows.map((ticket) => (
          <button
            key={ticket.id}
            type="button"
            className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50"
            onClick={() => setOpenId(ticket.id)}
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-slate-900">
                <span className="mr-2 font-mono text-xs text-slate-500">{ticket.code}</span>
                {ticket.title}
              </span>
              <span className="block text-xs text-slate-500">
                {titles.type(ticket.typeKey)} · {requesterText(ticket)}
              </span>
              <span className="block text-xs text-slate-500">
                {ticket.assignee === null
                  ? t('platform.tickets.unassigned')
                  : t('platform.tickets.assignedTo', { name: ticket.assignee.name ?? '—' })}
                {' · '}
                {formatMs(ticket.lastActivityAtMs)}
              </span>
            </span>
            <Sla ticket={ticket} />
            <Badge tone={CATEGORY_TONE[ticket.statusCategory]}>
              {titles.status(ticket.statusKey)}
            </Badge>
          </button>
        ))}
      </div>
      {nextBefore !== null && (
        <button type="button" className="btn btn-outline" onClick={() => void load(nextBefore)}>
          {t('platform.tickets.more')}
        </button>
      )}
    </div>
  );
};
