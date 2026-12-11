import type { PlatformShiftRow, PlatformStaffActionCount } from '@mezon/db-cloud';

export interface StaffWorkPerson {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly role: string;
  readonly status: string;
}

export interface StaffShiftView {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
  readonly endedBy: 'self' | 'superadmin' | null;
  readonly onBreak: boolean;
  readonly workedMs: number;
  readonly breakMs: number;
  readonly breakCount: number;
  readonly idleMarks: number;
  readonly idleMs: number;
  /** Still open after the "long shift" limit: most likely nobody pressed "finished". */
  readonly long: boolean;
}

export interface StaffWorkRow {
  readonly login: string;
  readonly name: string;
  readonly role: string;
  readonly status: string;
  readonly onShift: boolean;
  readonly onBreak: boolean;
  readonly shifts: number;
  readonly workedMs: number;
  readonly breakMs: number;
  readonly idleMarks: number;
  readonly idleMs: number;
  /** Completed changes of any kind, sign-ins and shift buttons left out. */
  readonly actions: number;
  readonly supportNotes: number;
  /** Help given to a user or a device: blocking, unblocking, a new password. */
  readonly userHelp: number;
  /** Null until the staff member has worked at least a quarter of an hour in the period. */
  readonly actionsPerHour: number | null;
  /** More work per hour than the limit in the settings: one person is not enough. */
  readonly overloaded: boolean;
}

const HOUR_MS = 3_600_000;
const MIN_WORKED_FOR_RATE_MS = HOUR_MS / 4;

/** Sign-ins and the shift buttons are not work done for somebody. */
const isWorkAction = (action: string) =>
  !action.startsWith('auth.') && !action.startsWith('shift.');
const isUserHelp = (action: string) => action.startsWith('user.') || action.startsWith('device.');

export function shiftView(
  shift: PlatformShiftRow,
  person: { readonly login: string; readonly name: string },
  nowMs: number,
  longShiftMs: number,
): StaffShiftView {
  const started = Number(shift.startedAtMs);
  const end = shift.endedAtMs === null ? nowMs : Number(shift.endedAtMs);
  const runningBreak =
    shift.breakStartedAtMs === null ? 0 : Math.max(nowMs - Number(shift.breakStartedAtMs), 0);
  const breakMs = Number(shift.breakTotalMs) + runningBreak;
  return {
    id: shift.id,
    login: person.login,
    name: person.name,
    startedAtMs: started,
    endedAtMs: shift.endedAtMs === null ? null : Number(shift.endedAtMs),
    endedBy: shift.endedBy,
    onBreak: shift.breakStartedAtMs !== null,
    workedMs: Math.max(end - started - breakMs, 0),
    breakMs,
    breakCount: shift.breakCount,
    idleMarks: shift.idleMarks,
    idleMs: Number(shift.idleTotalMs),
    long: shift.endedAtMs === null && nowMs - started > longShiftMs,
  };
}

/**
 * The work report of a period: one row per staff member, from their shifts (which started in the
 * period) and from what the audit journal says they did.
 */
export function buildStaffWork(input: {
  readonly people: readonly StaffWorkPerson[];
  readonly shifts: readonly PlatformShiftRow[];
  readonly actions: readonly PlatformStaffActionCount[];
  readonly nowMs: number;
  readonly longShiftMs: number;
  readonly actionsPerHourLimit: number;
}): { readonly staff: StaffWorkRow[]; readonly shifts: StaffShiftView[] } {
  const byId = new Map(input.people.map((p) => [p.id, p]));
  const shifts: StaffShiftView[] = [];
  const perPerson = new Map<string, StaffShiftView[]>();
  for (const shift of input.shifts) {
    const person = byId.get(shift.adminId);
    if (!person) continue;
    const view = shiftView(shift, person, input.nowMs, input.longShiftMs);
    shifts.push(view);
    const list = perPerson.get(person.id) ?? [];
    list.push(view);
    perPerson.set(person.id, list);
  }
  const staff = input.people.map((person): StaffWorkRow => {
    const own = perPerson.get(person.id) ?? [];
    const mine = input.actions.filter((a) => a.adminId === person.id && isWorkAction(a.action));
    const sum = (pick: (s: StaffShiftView) => number) => own.reduce((n, s) => n + pick(s), 0);
    const count = (keep: (action: string) => boolean) =>
      mine.reduce((n, a) => (keep(a.action) ? n + a.count : n), 0);
    const workedMs = sum((s) => s.workedMs);
    const actions = count(() => true);
    const actionsPerHour =
      workedMs >= MIN_WORKED_FOR_RATE_MS
        ? Math.round((actions / (workedMs / HOUR_MS)) * 10) / 10
        : null;
    const open = own.find((s) => s.endedAtMs === null);
    return {
      login: person.login,
      name: person.name,
      role: person.role,
      status: person.status,
      onShift: open !== undefined,
      onBreak: open?.onBreak ?? false,
      shifts: own.length,
      workedMs,
      breakMs: sum((s) => s.breakMs),
      idleMarks: sum((s) => s.idleMarks),
      idleMs: sum((s) => s.idleMs),
      actions,
      supportNotes: count((a) => a === 'support.note'),
      userHelp: count(isUserHelp),
      actionsPerHour,
      overloaded: actionsPerHour !== null && actionsPerHour > input.actionsPerHourLimit,
    };
  });
  return { staff, shifts };
}
