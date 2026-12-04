import React, { useCallback, useEffect, useState } from 'react';
import { type I18nKey, t } from '@mezon/i18n';
import {
  type PlatformOwnShift,
  type PlatformShift,
  type PlatformStaffWork,
  type PlatformStaffWorkRow,
  platformApi,
} from './api.js';
import { askReason, can, describePlatformError, formatMs, label } from './shared.js';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

function duration(ms: number): string {
  const minutes = Math.floor(ms / MINUTE_MS);
  return minutes < 60
    ? t('platform.work.durationMinutes', { minutes })
    : t('platform.work.duration', { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

type ShiftResult = Promise<PlatformOwnShift>;
type ShiftAction = () => ShiftResult;

/**
 * The staff member's own shift, in the panel's header: "started", break, "finished". The hours on
 * the timesheet come from these presses, so the buttons are always one click away.
 */
export const ShiftControl: React.FC = () => {
  const [own, setOwn] = useState<PlatformOwnShift | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    platformApi
      .getOwnShift()
      .then(setOwn)
      .catch(() => setOwn(null));
  }, []);

  const run = (action: ShiftAction) => {
    setBusy(true);
    action()
      .then(setOwn)
      .catch((err: unknown) => window.alert(describePlatformError(err)))
      .finally(() => setBusy(false));
  };

  if (!own) return null;
  const shift = own.shift;
  const button = 'rounded-lg px-3 py-1.5 font-semibold disabled:opacity-50';
  if (!shift) {
    return (
      <span className="flex items-center gap-2">
        <span className="text-slate-400">{t('platform.shift.off')}</span>
        <button
          type="button"
          disabled={busy}
          className={`${button} bg-emerald-500 text-white hover:bg-emerald-400`}
          onClick={() => run(() => platformApi.startShift())}
        >
          {t('platform.shift.start')}
        </button>
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2">
      <span className={shift.onBreak ? 'text-amber-300' : 'text-emerald-300'}>
        {shift.onBreak
          ? t('platform.shift.onBreak')
          : t('platform.shift.on', { time: duration(shift.workedMs) })}
      </span>
      <button
        type="button"
        disabled={busy}
        className={`${button} bg-white/10 hover:bg-white/20`}
        onClick={() => run(() => platformApi.setShiftBreak(!shift.onBreak))}
      >
        {t(shift.onBreak ? 'platform.shift.resume' : 'platform.shift.break')}
      </button>
      <button
        type="button"
        disabled={busy}
        className={`${button} bg-white/10 hover:bg-white/20`}
        onClick={() => {
          if (window.confirm(t('platform.shift.endConfirm'))) run(() => platformApi.endShift());
        }}
      >
        {t('platform.shift.end')}
      </button>
    </span>
  );
};

type Period = 'today' | 'week' | 'month';
const PERIODS: ReadonlyArray<{ readonly id: Period; readonly label: I18nKey }> = [
  { id: 'today', label: 'platform.work.period.today' },
  { id: 'week', label: 'platform.work.period.week' },
  { id: 'month', label: 'platform.work.period.month' },
];

/** Tashkent has no daylight saving: its day starts five hours before the UTC one. */
const TASHKENT_OFFSET_MS = 5 * 3_600_000;
function periodStart(period: Period, nowMs: number): number {
  const today = Math.floor((nowMs + TASHKENT_OFFSET_MS) / DAY_MS) * DAY_MS - TASHKENT_OFFSET_MS;
  if (period === 'today') return today;
  return today - (period === 'week' ? 6 : 29) * DAY_MS;
}

const th = 'px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';
const td = 'px-3 py-2 text-sm text-slate-700';

function stateOf(row: PlatformStaffWorkRow): { readonly text: string; readonly tone: string } {
  if (row.onBreak)
    return { text: t('platform.work.state.break'), tone: 'bg-amber-50 text-amber-700' };
  if (row.onShift) {
    return { text: t('platform.work.state.on'), tone: 'bg-emerald-50 text-emerald-700' };
  }
  return { text: t('platform.work.state.off'), tone: 'bg-slate-100 text-slate-500' };
}

const idleText = (marks: number, ms: number) =>
  marks === 0 ? '—' : t('platform.work.idleValue', { marks, time: duration(ms) });

const StaffTable: React.FC<{ readonly work: PlatformStaffWork }> = ({ work }) => (
  <section className="card overflow-x-auto">
    <table className="min-w-full divide-y divide-slate-100">
      <thead>
        <tr>
          <th className={th}>{t('platform.work.col.staff')}</th>
          <th className={th}>{t('platform.work.col.state')}</th>
          <th className={th}>{t('platform.work.col.shifts')}</th>
          <th className={th}>{t('platform.work.col.worked')}</th>
          <th className={th}>{t('platform.work.col.breaks')}</th>
          <th className={th}>{t('platform.work.col.idle')}</th>
          <th className={th}>{t('platform.work.col.actions')}</th>
          <th className={th}>{t('platform.work.col.notes')}</th>
          <th className={th}>{t('platform.work.col.help')}</th>
          <th className={th}>{t('platform.work.col.pace')}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {work.staff.map((row) => {
          const state = stateOf(row);
          return (
            <tr key={row.login} className={row.status === 'active' ? '' : 'opacity-60'}>
              <td className={td}>
                <p className="font-semibold text-slate-900">{row.name}</p>
                <p className="text-xs text-slate-500">
                  {row.login} · {label('platform.staffRole', row.role)}
                </p>
              </td>
              <td className={td}>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${state.tone}`}>
                  {state.text}
                </span>
              </td>
              <td className={td}>{row.shifts}</td>
              <td className={td}>{row.shifts === 0 ? '—' : duration(row.workedMs)}</td>
              <td className={td}>{row.breakMs === 0 ? '—' : duration(row.breakMs)}</td>
              <td className={`${td} ${row.idleMarks !== 0 ? 'text-amber-700' : ''}`}>
                {idleText(row.idleMarks, row.idleMs)}
              </td>
              <td className={`${td} font-semibold text-slate-900`}>{row.actions}</td>
              <td className={td}>{row.supportNotes}</td>
              <td className={td}>{row.userHelp}</td>
              <td className={td}>
                {row.actionsPerHour === null ? '—' : row.actionsPerHour}
                {row.overloaded && (
                  <p className="text-xs text-red-700">
                    {t('platform.work.overloaded', { limit: work.targets.actionsPerHourLimit })}
                  </p>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </section>
);

const Timesheet: React.FC<{
  readonly work: PlatformStaffWork;
  readonly onForceEnd: (shift: PlatformShift) => void;
}> = ({ work, onForceEnd }) => (
  <section className="card overflow-x-auto">
    <h2 className="border-b border-slate-100 px-4 py-3 font-bold text-slate-900">
      {t('platform.work.timesheet')}
    </h2>
    {work.shifts.length === 0 ? (
      <p className="px-4 py-6 text-sm text-slate-500">{t('platform.work.empty')}</p>
    ) : (
      <table className="min-w-full divide-y divide-slate-100">
        <thead>
          <tr>
            <th className={th}>{t('platform.work.col.staff')}</th>
            <th className={th}>{t('platform.work.col.started')}</th>
            <th className={th}>{t('platform.work.col.ended')}</th>
            <th className={th}>{t('platform.work.col.worked')}</th>
            <th className={th}>{t('platform.work.col.breaks')}</th>
            <th className={th}>{t('platform.work.col.idle')}</th>
            <th className={th} />
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {work.shifts.map((shift) => (
            <tr key={shift.id}>
              <td className={td}>
                <p className="font-semibold text-slate-900">{shift.name}</p>
                <p className="text-xs text-slate-500">{shift.login}</p>
              </td>
              <td className={td}>{formatMs(shift.startedAtMs)}</td>
              <td className={td}>
                {shift.endedAtMs === null ? (
                  <span className="font-semibold text-emerald-700">{t('platform.work.open')}</span>
                ) : (
                  formatMs(shift.endedAtMs)
                )}
                {shift.endedBy === 'superadmin' && (
                  <p className="text-xs text-slate-500">{t('platform.work.endedBy.superadmin')}</p>
                )}
                {shift.long && (
                  <p className="text-xs text-red-700">
                    {t('platform.work.long', { hours: work.targets.longShiftHours })}
                  </p>
                )}
              </td>
              <td className={td}>{duration(shift.workedMs)}</td>
              <td className={td}>{shift.breakMs === 0 ? '—' : duration(shift.breakMs)}</td>
              <td className={`${td} ${shift.idleMarks !== 0 ? 'text-amber-700' : ''}`}>
                {idleText(shift.idleMarks, shift.idleMs)}
              </td>
              <td className={`${td} text-right`}>
                {shift.endedAtMs === null && can('superadmin') && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => onForceEnd(shift)}
                  >
                    {t('platform.work.forceEnd')}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
  </section>
);

const Targets: React.FC<{ readonly targets: PlatformStaffWork['targets'] }> = ({ targets }) => {
  const rows: ReadonlyArray<readonly [I18nKey, string]> = [
    [
      'platform.work.target.firstResponse',
      t('platform.work.unit.minutes', { value: targets.firstResponseMinutes }),
    ],
    [
      'platform.work.target.resolveNormal',
      t('platform.work.unit.hours', { value: targets.resolveHoursNormal }),
    ],
    [
      'platform.work.target.resolveUrgent',
      t('platform.work.unit.hours', { value: targets.resolveHoursUrgent }),
    ],
    ['platform.work.target.reopen', t('platform.work.unit.days', { value: targets.reopenDays })],
    [
      'platform.work.target.pace',
      t('platform.work.unit.count', { value: targets.actionsPerHourLimit }),
    ],
  ];
  return (
    <section className="card">
      <h2 className="border-b border-slate-100 px-4 py-3 font-bold text-slate-900">
        {t('platform.work.targets')}
      </h2>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-2 px-4 py-3 text-sm md:grid-cols-2">
        {rows.map(([key, value]) => (
          <div key={key} className="flex justify-between gap-4">
            <dt className="text-slate-600">{t(key)}</dt>
            <dd className="font-semibold text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
        {t('platform.work.targetsHint')}
      </p>
    </section>
  );
};

/** Who worked how much and did what: the timesheet and the work count, read from the records. */
export const PlatformWorkView: React.FC = () => {
  const [period, setPeriod] = useState<Period>('week');
  const [work, setWork] = useState<PlatformStaffWork | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const nowMs = Date.now();
      setWork(await platformApi.getStaffWork(periodStart(period, nowMs), nowMs));
    } catch (err) {
      setError(describePlatformError(err));
    }
  }, [period]);

  useEffect(() => {
    void load();
  }, [load]);

  const forceEnd = (shift: PlatformShift) => {
    const reason = askReason(t('platform.work.forceEndQuestion', { name: shift.name }));
    if (reason === null) return;
    platformApi
      .endStaffShift(shift.login, reason)
      .then(load)
      .catch((err: unknown) => setError(describePlatformError(err)));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="flex-1 text-xl font-bold text-slate-900">{t('platform.work.title')}</h1>
        <div className="flex gap-1">
          {PERIODS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setPeriod(item.id)}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                period === item.id
                  ? 'bg-slate-900 text-white'
                  : 'bg-white text-slate-600 hover:bg-slate-100'
              }`}
            >
              {t(item.label)}
            </button>
          ))}
        </div>
      </div>
      {error !== null && (
        <p role="alert" className="card border-red-300 bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {work && (
        <>
          <p className="text-sm text-slate-600">
            {t('platform.work.hint', { minutes: work.targets.idleMinutes })}
          </p>
          <StaffTable work={work} />
          <Timesheet work={work} onForceEnd={forceEnd} />
          <Targets targets={work.targets} />
        </>
      )}
    </div>
  );
};
