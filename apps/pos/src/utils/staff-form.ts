import { normalizeUsername, validateFullName, validatePinFormat } from '@mezon/domain';

export type StaffRole = 'owner' | 'manager' | 'cashier';

/** What the signed-in person may do on the staff page (mirrors the hub's users:* rights). */
export function staffRights(role: StaffRole | null): {
  readonly canEdit: boolean;
  readonly canUnlock: boolean;
} {
  return { canEdit: role === 'owner', canUnlock: role === 'owner' || role === 'manager' };
}

export type StaffFormError =
  'staff.err.name' | 'staff.err.username' | 'staff.err.pin' | 'staff.err.pinMismatch';

/**
 * Checks the "new employee" / "new PIN" form in the kassa before it goes to the hub, so the
 * cashier sees which field is wrong in their language. The hub checks everything again.
 */
export function checkStaffForm(input: {
  readonly fullName?: string;
  readonly username?: string;
  readonly pin?: string;
  readonly pinAgain?: string;
}): StaffFormError | null {
  if (input.fullName !== undefined) {
    try {
      validateFullName(input.fullName);
    } catch {
      return 'staff.err.name';
    }
  }
  if (input.username !== undefined) {
    try {
      normalizeUsername(input.username);
    } catch {
      return 'staff.err.username';
    }
  }
  if (input.pin !== undefined) {
    try {
      validatePinFormat(input.pin);
    } catch {
      return 'staff.err.pin';
    }
    if (input.pin !== input.pinAgain) return 'staff.err.pinMismatch';
  }
  return null;
}

/** A login suggestion from a name: "Ali Valiyev" → "ali.valiyev" (ASCII only). */
export function suggestUsername(fullName: string): string {
  const map: Readonly<Record<string, string>> = { ʻ: '', ʼ: '', "'": '', '’': '', '‘': '' };
  return fullName
    .trim()
    .toLowerCase()
    .replace(/[ʻʼ'’‘]/g, (c) => map[c] ?? '')
    .replace(/\s+/g, '.')
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 64);
}
