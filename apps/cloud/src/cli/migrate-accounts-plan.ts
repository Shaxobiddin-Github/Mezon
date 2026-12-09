/**
 * The decision part of `accounts:migrate` (specification 18.11): given the existing cabinet and
 * kassa users, the phone list the operator prepared and what the unified account tables already
 * hold, work out what has to be written and what cannot be decided by a script. Pure: no database,
 * no clock. The command in `migrate-accounts.ts` loads the inputs and carries the actions out.
 *
 * Neither `cloud_users` nor the kassa `users` table has a phone number, and an account cannot
 * exist without one. So a user is linked only when the operator's list names their phone; everyone
 * else is reported as waiting and links the number at first sign-in.
 */

export type LegacySource = 'cabinet' | 'kassa';

export type MigratedMembershipKind = 'org_owner' | 'branch_manager' | 'org_staff';

export interface LegacyUser {
  readonly source: LegacySource;
  readonly organizationId: string;
  readonly userId: string;
  readonly username: string;
  /** Cabinet sign-in name (unique across organizations); null for kassa users. */
  readonly login: string | null;
  readonly role: string;
  readonly active: boolean;
  /** Cabinet only: the kassa user this cabinet user is (`cloud_users.hub_user_id`). */
  readonly hubUserId: string | null;
  /** Kassa only. */
  readonly fullName: string | null;
}

export interface PhoneListRow {
  readonly line: number;
  readonly source: LegacySource;
  /** Required for kassa rows; optional for cabinet rows found by login. */
  readonly organizationId: string | null;
  /** Cabinet: login (or username when the organization is given). Kassa: username. */
  readonly name: string;
  readonly phone: string;
}

export interface ExistingAccount {
  readonly id: string;
  readonly phone: string;
  readonly status: 'active' | 'blocked' | 'archived';
}

export interface ExistingMembership {
  readonly id: string;
  readonly accountId: string;
  readonly kind: string;
  readonly status: string;
  readonly organizationId: string;
  readonly branchId: string | null;
  readonly regionId: string | null;
  readonly legacyCloudUserId: string | null;
  readonly legacyHubUserId: string | null;
}

export type ConflictCode =
  | 'bad_line'
  | 'invalid_phone'
  | 'phone_not_allowed'
  | 'unknown_user'
  | 'several_phones'
  | 'phone_in_several_organizations'
  | 'phone_shared_in_organization'
  | 'unknown_role'
  | 'account_blocked'
  | 'linked_to_other_phone'
  | 'linked_separately'
  | 'membership_taken';

export interface PlanConflict {
  readonly code: ConflictCode;
  readonly organizationId: string | null;
  /** Who it is about, ready to print: `cabinet owner@shop.uz`, `kassa kassir1`, or a file line. */
  readonly subject: string;
  readonly detail: string;
}

export type PlanAction =
  | { readonly type: 'create_account'; readonly phone: string; readonly displayName: string | null }
  | {
      readonly type: 'create_membership';
      readonly phone: string;
      readonly kind: MigratedMembershipKind;
      readonly organizationId: string;
      readonly legacyCloudUserId: string | null;
      readonly legacyHubUserId: string | null;
    }
  | {
      /** Fills legacy ids that are still empty on a membership that already exists. */
      readonly type: 'set_legacy_ids';
      readonly membershipId: string;
      readonly legacyCloudUserId: string | null;
      readonly legacyHubUserId: string | null;
    };

export type OutcomeResult =
  | 'link_new_account'
  | 'link_existing_account'
  | 'link_existing_membership'
  | 'already_linked'
  | 'waiting_for_phone'
  | 'inactive'
  | 'conflict';

export interface PlanOutcome {
  readonly organizationId: string;
  readonly subject: string;
  readonly result: OutcomeResult;
  readonly kind: MigratedMembershipKind | null;
  readonly phone: string | null;
  readonly detail: string;
}

export interface MigrationPlan {
  readonly actions: readonly PlanAction[];
  readonly outcomes: readonly PlanOutcome[];
  readonly conflicts: readonly PlanConflict[];
}

export interface PlanInput {
  readonly users: readonly LegacyUser[];
  readonly phoneRows: readonly PhoneListRow[];
  /** Rows of the phone list that could not be read at all. */
  readonly badLines?: readonly { readonly line: number; readonly detail: string }[];
  readonly accounts: readonly ExistingAccount[];
  readonly memberships: readonly ExistingMembership[];
  readonly allowedPhonePrefixes: readonly string[];
  /** Only this organization is planned; the whole phone list is still checked for collisions. */
  readonly onlyOrganizationId?: string | null;
  /** One person may hold roles in several organizations (an owner of two shops). Off by default. */
  readonly allowCrossOrganization?: boolean;
}

const E164 = /^\+[1-9][0-9]{9,14}$/;

/** `+998 (90) 123-45-67` → `+998901234567`. Null when it is not a full international number. */
export function normalizeListPhone(raw: string): string | null {
  const compact = raw.replace(/[\s()\-.]/g, '');
  return E164.test(compact) ? compact : null;
}

/** `+998901234567` → `+99890*****67`: enough for the operator to recognise, not a full number. */
export function maskPhone(phone: string): string {
  if (phone.length <= 8) return phone;
  return `${phone.slice(0, 6)}${'*'.repeat(phone.length - 8)}${phone.slice(-2)}`;
}

export function membershipKindForRole(role: string): MigratedMembershipKind | null {
  if (role === 'owner') return 'org_owner';
  if (role === 'manager') return 'branch_manager';
  if (role === 'cashier') return 'org_staff';
  return null;
}

/**
 * Reads the operator's phone list: `source,organization_id,name,phone` per line, `,` or `;`
 * between the columns, `#` starts a comment, a header line is allowed.
 */
export function parsePhoneList(text: string): {
  readonly rows: PhoneListRow[];
  readonly badLines: { readonly line: number; readonly detail: string }[];
} {
  const rows: PhoneListRow[] = [];
  const badLines: { line: number; detail: string }[] = [];
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  lines.forEach((rawLine, index) => {
    const line = index + 1;
    // `#` starts a comment, also after the columns (the template puts the role there).
    const trimmed = rawLine.replace(/(^|\s)#.*$/, '').trim();
    if (trimmed === '') return;
    const cells = trimmed.split(/[,;]/).map((c) => c.trim());
    if (cells[0]?.toLowerCase() === 'source') return;
    if (cells.length !== 4) {
      badLines.push({ line, detail: 'expected 4 columns: source,organization_id,name,phone' });
      return;
    }
    const [source, organizationId, name, phone] = cells as [string, string, string, string];
    if (source !== 'cabinet' && source !== 'kassa') {
      badLines.push({ line, detail: 'source must be cabinet or kassa' });
      return;
    }
    if (name === '') {
      badLines.push({ line, detail: 'name is empty' });
      return;
    }
    if (source === 'kassa' && organizationId === '') {
      badLines.push({ line, detail: 'a kassa row needs organization_id' });
      return;
    }
    // An empty phone is how the template looks before it is filled in: not an error.
    if (phone === '') return;
    rows.push({
      line,
      source,
      organizationId: organizationId === '' ? null : organizationId.toLowerCase(),
      name,
      phone,
    });
  });
  return { rows, badLines };
}

interface Subject {
  readonly organizationId: string;
  cabinet: LegacyUser | null;
  kassa: LegacyUser | null;
  readonly kind: MigratedMembershipKind | null;
}

const norm = (value: string): string => value.trim().toLowerCase();

function userLabel(user: LegacyUser): string {
  return `${user.source} ${user.login ?? user.username}`;
}

function subjectLabel(subject: Subject): string {
  return [subject.cabinet, subject.kassa]
    .filter((u): u is LegacyUser => u !== null)
    .map(userLabel)
    .join(' + ');
}

export function planAccountMigration(input: PlanInput): MigrationPlan {
  const actions: PlanAction[] = [];
  const outcomes: PlanOutcome[] = [];
  const conflicts: PlanConflict[] = [];
  const only = input.onlyOrganizationId ? norm(input.onlyOrganizationId) : null;
  const inScope = (organizationId: string) => only === null || organizationId === only;

  for (const bad of input.badLines ?? []) {
    conflicts.push({
      code: 'bad_line',
      organizationId: null,
      subject: `line ${String(bad.line)}`,
      detail: bad.detail,
    });
  }

  // ---- who is there: one subject per person, a cabinet user and their kassa user together
  const activeUsers: LegacyUser[] = [];
  for (const user of input.users) {
    if (user.active) {
      activeUsers.push(user);
    } else if (inScope(user.organizationId)) {
      outcomes.push({
        organizationId: user.organizationId,
        subject: userLabel(user),
        result: 'inactive',
        kind: null,
        phone: null,
        detail: 'switched off: not migrated',
      });
    }
  }
  const kassaById = new Map<string, LegacyUser>();
  for (const user of activeUsers) {
    if (user.source === 'kassa') kassaById.set(`${user.organizationId}|${norm(user.userId)}`, user);
  }
  const subjects: Subject[] = [];
  const subjectOfUser = new Map<LegacyUser, Subject>();
  const pairedKassa = new Set<LegacyUser>();
  for (const user of activeUsers) {
    if (user.source !== 'cabinet') continue;
    const kassa =
      user.hubUserId === null
        ? null
        : (kassaById.get(`${user.organizationId}|${norm(user.hubUserId)}`) ?? null);
    const usableKassa = kassa !== null && !pairedKassa.has(kassa) ? kassa : null;
    if (usableKassa) pairedKassa.add(usableKassa);
    const subject: Subject = {
      organizationId: user.organizationId,
      cabinet: user,
      kassa: usableKassa,
      kind: membershipKindForRole(user.role),
    };
    subjects.push(subject);
    subjectOfUser.set(user, subject);
    if (usableKassa) subjectOfUser.set(usableKassa, subject);
  }
  for (const user of activeUsers) {
    if (user.source !== 'kassa' || pairedKassa.has(user)) continue;
    const subject: Subject = {
      organizationId: user.organizationId,
      cabinet: null,
      kassa: user,
      kind: membershipKindForRole(user.role),
    };
    subjects.push(subject);
    subjectOfUser.set(user, subject);
  }

  // ---- the phone list: which phone the operator gave to whom
  const cabinetByLogin = new Map<string, LegacyUser>();
  const byOrgAndName = new Map<string, LegacyUser>();
  for (const user of activeUsers) {
    if (user.source === 'cabinet' && user.login !== null) {
      cabinetByLogin.set(norm(user.login), user);
      byOrgAndName.set(`cabinet|${user.organizationId}|${norm(user.login)}`, user);
    }
    const key = `${user.source}|${user.organizationId}|${norm(user.username)}`;
    if (!byOrgAndName.has(key)) byOrgAndName.set(key, user);
  }
  const phonesOfSubject = new Map<Subject, Set<string>>();
  for (const row of input.phoneRows) {
    const rowLabel = `line ${String(row.line)} (${row.source} ${row.name})`;
    const user =
      row.organizationId !== null
        ? byOrgAndName.get(`${row.source}|${row.organizationId}|${norm(row.name)}`)
        : cabinetByLogin.get(norm(row.name));
    const rowInScope = user ? inScope(user.organizationId) : only === null;
    const phone = normalizeListPhone(row.phone);
    if (phone === null) {
      if (rowInScope) {
        conflicts.push({
          code: 'invalid_phone',
          organizationId: user?.organizationId ?? row.organizationId,
          subject: rowLabel,
          detail: 'the phone must be a full international number, for example +998901234567',
        });
      }
      continue;
    }
    if (!input.allowedPhonePrefixes.some((prefix) => phone.startsWith(prefix))) {
      if (rowInScope) {
        conflicts.push({
          code: 'phone_not_allowed',
          organizationId: user?.organizationId ?? row.organizationId,
          subject: rowLabel,
          detail: `${maskPhone(phone)} cannot sign in (setting identity.phone.allowed_prefixes)`,
        });
      }
      continue;
    }
    if (!user) {
      if (rowInScope || (row.organizationId !== null && inScope(row.organizationId))) {
        conflicts.push({
          code: 'unknown_user',
          organizationId: row.organizationId,
          subject: rowLabel,
          detail: 'no active user with this name',
        });
      }
      continue;
    }
    const subject = subjectOfUser.get(user);
    if (!subject) continue;
    const set = phonesOfSubject.get(subject) ?? new Set<string>();
    set.add(phone);
    phonesOfSubject.set(subject, set);
  }

  const phoneOf = new Map<Subject, string>();
  const blocked = new Set<Subject>();
  const conflict = (subject: Subject, code: ConflictCode, detail: string, phone: string | null) => {
    blocked.add(subject);
    if (!inScope(subject.organizationId)) return;
    conflicts.push({
      code,
      organizationId: subject.organizationId,
      subject: subjectLabel(subject),
      detail,
    });
    outcomes.push({
      organizationId: subject.organizationId,
      subject: subjectLabel(subject),
      result: 'conflict',
      kind: subject.kind,
      phone,
      detail: `${code}: ${detail}`,
    });
  };
  for (const [subject, phones] of phonesOfSubject) {
    if (phones.size > 1) {
      conflict(
        subject,
        'several_phones',
        `the list gives ${String(phones.size)} different phones for one person`,
        null,
      );
      continue;
    }
    const [phone] = [...phones];
    if (phone !== undefined) phoneOf.set(subject, phone);
  }

  // ---- what already exists
  const accountById = new Map(input.accounts.map((a) => [a.id, a]));
  const accountByPhone = new Map(
    input.accounts.filter((a) => a.status !== 'archived').map((a) => [a.phone, a]),
  );
  const membershipsByAccount = new Map<string, ExistingMembership[]>();
  for (const m of input.memberships) {
    const list = membershipsByAccount.get(m.accountId) ?? [];
    list.push(m);
    membershipsByAccount.set(m.accountId, list);
  }

  // ---- collisions between people who were given the same phone
  const subjectsByPhone = new Map<string, Subject[]>();
  for (const [subject, phone] of phoneOf) {
    const list = subjectsByPhone.get(phone) ?? [];
    list.push(subject);
    subjectsByPhone.set(phone, list);
  }
  for (const [phone, sharing] of subjectsByPhone) {
    const organizations = new Set(sharing.map((s) => s.organizationId));
    const account = accountByPhone.get(phone);
    for (const m of account ? (membershipsByAccount.get(account.id) ?? []) : []) {
      organizations.add(m.organizationId);
    }
    if (organizations.size > 1 && !input.allowCrossOrganization) {
      for (const subject of sharing) {
        conflict(
          subject,
          'phone_in_several_organizations',
          `${maskPhone(phone)} is used in ${String(organizations.size)} organizations; if it is one person, run again with --allow-cross-org yes`,
          phone,
        );
      }
      continue;
    }
    for (const organizationId of organizations) {
      const inOrg = sharing.filter((s) => s.organizationId === organizationId);
      const withCabinet = inOrg.filter((s) => s.cabinet !== null);
      const withKassa = inOrg.filter((s) => s.kassa !== null);
      if (withCabinet.length > 1 || withKassa.length > 1) {
        for (const subject of inOrg) {
          conflict(
            subject,
            'phone_shared_in_organization',
            `${maskPhone(phone)} is given to ${String(inOrg.length)} different users of this organization`,
            phone,
          );
        }
        continue;
      }
      // A cabinet user and a kassa user with one phone and one role are one person: one role row.
      const [first, second] = inOrg;
      if (first && second && first.kind === second.kind) {
        const keep = first.cabinet !== null ? first : second;
        const drop = keep === first ? second : first;
        keep.kassa = drop.kassa;
        phoneOf.delete(drop);
        blocked.add(drop);
      }
    }
  }

  // ---- decide per person
  const plannedAccounts = new Set<string>();
  for (const subject of subjects) {
    if (blocked.has(subject) || !inScope(subject.organizationId)) continue;
    const label = subjectLabel(subject);
    const phone = phoneOf.get(subject) ?? null;
    const cloudId = subject.cabinet?.userId ?? null;
    const hubId = subject.kassa?.userId ?? null;
    const base = { organizationId: subject.organizationId, subject: label, kind: subject.kind };

    const linked = input.memberships.filter(
      (m) =>
        m.organizationId === subject.organizationId &&
        ((cloudId !== null && m.legacyCloudUserId === cloudId) ||
          (hubId !== null &&
            m.legacyHubUserId !== null &&
            norm(m.legacyHubUserId) === norm(hubId))),
    );
    if (linked.length > 1) {
      conflict(
        subject,
        'linked_separately',
        'the cabinet user and the kassa user are already linked to two different roles',
        phone,
      );
      continue;
    }
    const existing = linked[0];
    if (existing) {
      const account = accountById.get(existing.accountId);
      if (phone !== null && account && account.phone !== phone) {
        conflict(
          subject,
          'linked_to_other_phone',
          `already linked to ${maskPhone(account.phone)}, the list says ${maskPhone(phone)}; a number is changed by its owner, not by this command`,
          phone,
        );
        continue;
      }
      const fillCloud = existing.legacyCloudUserId === null ? cloudId : null;
      const fillHub = existing.legacyHubUserId === null ? hubId : null;
      if (fillCloud !== null || fillHub !== null) {
        actions.push({
          type: 'set_legacy_ids',
          membershipId: existing.id,
          legacyCloudUserId: fillCloud,
          legacyHubUserId: fillHub,
        });
      }
      outcomes.push({
        ...base,
        result: 'already_linked',
        phone: account?.phone ?? phone,
        detail:
          existing.status === 'active'
            ? 'nothing to do'
            : `role is ${existing.status} (see the resume command)`,
      });
      continue;
    }

    if (phone === null) {
      outcomes.push({
        ...base,
        result: 'waiting_for_phone',
        phone: null,
        detail: 'no phone in the list: links the number at first sign-in',
      });
      continue;
    }
    if (subject.kind === null) {
      conflict(
        subject,
        'unknown_role',
        `role "${(subject.cabinet ?? subject.kassa)?.role ?? ''}" has no matching account role`,
        phone,
      );
      continue;
    }

    const membership: PlanAction = {
      type: 'create_membership',
      phone,
      kind: subject.kind,
      organizationId: subject.organizationId,
      legacyCloudUserId: cloudId,
      legacyHubUserId: hubId,
    };
    const account = accountByPhone.get(phone);
    if (!account) {
      if (!plannedAccounts.has(phone)) {
        plannedAccounts.add(phone);
        actions.push({
          type: 'create_account',
          phone,
          displayName: subject.kassa?.fullName ?? subject.cabinet?.username ?? null,
        });
        outcomes.push({ ...base, result: 'link_new_account', phone, detail: 'new account' });
      } else {
        outcomes.push({
          ...base,
          result: 'link_existing_account',
          phone,
          detail: 'account created earlier in this run',
        });
      }
      actions.push(membership);
      continue;
    }
    if (account.status === 'blocked') {
      conflict(subject, 'account_blocked', `the account of ${maskPhone(phone)} is blocked`, phone);
      continue;
    }
    const sameScope = (membershipsByAccount.get(account.id) ?? []).find(
      (m) =>
        m.organizationId === subject.organizationId &&
        m.kind === subject.kind &&
        m.branchId === null &&
        m.regionId === null,
    );
    if (!sameScope) {
      actions.push(membership);
      outcomes.push({
        ...base,
        result: 'link_existing_account',
        phone,
        detail: 'the phone already has an account: the role is added to it',
      });
      continue;
    }
    // The person already holds this very role (it was given through the new sign-in). It can
    // only be marked as theirs when it is not marked as somebody else's.
    if (sameScope.legacyCloudUserId !== null || sameScope.legacyHubUserId !== null) {
      conflict(
        subject,
        'membership_taken',
        `${maskPhone(phone)} already holds this role for another migrated user`,
        phone,
      );
      continue;
    }
    actions.push({
      type: 'set_legacy_ids',
      membershipId: sameScope.id,
      legacyCloudUserId: cloudId,
      legacyHubUserId: hubId,
    });
    outcomes.push({
      ...base,
      result: 'link_existing_membership',
      phone,
      detail: 'the account already holds this role: it is marked as migrated',
    });
  }

  return { actions, outcomes, conflicts };
}

export interface PlanSummary {
  readonly accountsToCreate: number;
  readonly membershipsToCreate: number;
  readonly membershipsToUpdate: number;
  readonly alreadyLinked: number;
  readonly waitingForPhone: number;
  readonly inactive: number;
  readonly conflicts: number;
}

export function summarizePlan(plan: MigrationPlan): PlanSummary {
  const count = (result: OutcomeResult) => plan.outcomes.filter((o) => o.result === result).length;
  return {
    accountsToCreate: plan.actions.filter((a) => a.type === 'create_account').length,
    membershipsToCreate: plan.actions.filter((a) => a.type === 'create_membership').length,
    membershipsToUpdate: plan.actions.filter((a) => a.type === 'set_legacy_ids').length,
    alreadyLinked: count('already_linked'),
    waitingForPhone: count('waiting_for_phone'),
    inactive: count('inactive'),
    conflicts: plan.conflicts.length,
  };
}
