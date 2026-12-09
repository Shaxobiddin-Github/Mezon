import { describe, expect, it } from 'vitest';
import { checkStaffForm, staffRights, suggestUsername } from './staff-form.js';

describe('C32 staff form', () => {
  it('gives the same rights as the hub: owner edits, manager only unlocks, cashier nothing', () => {
    expect(staffRights('owner')).toEqual({ canEdit: true, canUnlock: true });
    expect(staffRights('manager')).toEqual({ canEdit: false, canUnlock: true });
    expect(staffRights('cashier')).toEqual({ canEdit: false, canUnlock: false });
    expect(staffRights(null)).toEqual({ canEdit: false, canUnlock: false });
  });

  it('accepts a correct new employee', () => {
    expect(
      checkStaffForm({
        fullName: 'Ali Valiyev',
        username: 'ali.v',
        pin: '480261',
        pinAgain: '480261',
      }),
    ).toBeNull();
  });

  it('names the wrong field', () => {
    const ok = { fullName: 'Ali', username: 'ali', pin: '480261', pinAgain: '480261' };
    expect(checkStaffForm({ ...ok, fullName: '   ' })).toBe('staff.err.name');
    expect(checkStaffForm({ ...ok, username: 'Ali Valiyev' })).toBe('staff.err.username');
    expect(checkStaffForm({ ...ok, username: 'a' })).toBe('staff.err.username');
    expect(checkStaffForm({ ...ok, pin: '1234', pinAgain: '1234' })).toBe('staff.err.pin');
    expect(checkStaffForm({ ...ok, pin: '111111', pinAgain: '111111' })).toBe('staff.err.pin');
    expect(checkStaffForm({ ...ok, pin: '123456', pinAgain: '123456' })).toBe('staff.err.pin');
    expect(checkStaffForm({ ...ok, pinAgain: '480262' })).toBe('staff.err.pinMismatch');
  });

  it('checks only the fields a dialog has (PIN change, rename)', () => {
    expect(checkStaffForm({ pin: '480261', pinAgain: '480261' })).toBeNull();
    expect(checkStaffForm({ fullName: 'Vali' })).toBeNull();
    expect(checkStaffForm({ fullName: '' })).toBe('staff.err.name');
  });

  it('suggests an ASCII login the hub accepts', () => {
    expect(suggestUsername('Ali Valiyev')).toBe('ali.valiyev');
    expect(suggestUsername('  Gʻayrat  Oʻktamov ')).toBe('gayrat.oktamov');
    expect(suggestUsername('Шерзод')).toBe('');
    for (const name of ['Ali Valiyev', 'Gʻayrat Oʻktamov', 'Ma’ruf 2']) {
      const login = suggestUsername(name);
      expect(checkStaffForm({ username: login })).toBeNull();
    }
  });
});
