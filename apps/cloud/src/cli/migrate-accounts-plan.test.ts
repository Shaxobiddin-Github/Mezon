import { describe, expect, it } from 'vitest';
import {
  type ExistingAccount,
  type ExistingMembership,
  type LegacyUser,
  type PlanInput,
  maskPhone,
  normalizeListPhone,
  parsePhoneList,
  planAccountMigration,
  summarizePlan,
} from './migrate-accounts-plan.js';

const ORG_A = '01940000-0000-7000-8000-00000000000a';
const ORG_B = '01940000-0000-7000-8000-00000000000b';

function cabinet(over: Partial<LegacyUser> & { userId: string; login: string }): LegacyUser {
  return {
    source: 'cabinet',
    organizationId: ORG_A,
    username: 'Administrator',
    role: 'owner',
    active: true,
    hubUserId: null,
    fullName: null,
    ...over,
  };
}

function kassa(over: Partial<LegacyUser> & { userId: string; username: string }): LegacyUser {
  return {
    source: 'kassa',
    organizationId: ORG_A,
    login: null,
    role: 'cashier',
    active: true,
    hubUserId: null,
    fullName: 'Kassir',
    ...over,
  };
}

function plan(
  input: Partial<PlanInput> & { users: LegacyUser[]; list: string },
): ReturnType<typeof planAccountMigration> {
  const parsed = parsePhoneList(input.list);
  return planAccountMigration({
    accounts: [],
    memberships: [],
    allowedPhonePrefixes: ['+998'],
    ...input,
    phoneRows: parsed.rows,
    badLines: parsed.badLines,
  });
}

function membership(over: Partial<ExistingMembership> & { id: string }): ExistingMembership {
  return {
    accountId: 'acc-1',
    kind: 'org_owner',
    status: 'active',
    organizationId: ORG_A,
    branchId: null,
    regionId: null,
    legacyCloudUserId: null,
    legacyHubUserId: null,
    ...over,
  };
}

describe('accounts:migrate - phone list', () => {
  it('reads lines with , or ; and skips the header, comments and unfilled template lines', () => {
    const parsed = parsePhoneList(
      [
        '﻿source,organization_id,name,phone',
        '# Guzar',
        `cabinet,,owner@shop.uz,+998 90 123-45-67  # owner`,
        `kassa;${ORG_A.toUpperCase()};kassir1;+998911112233`,
        `kassa,${ORG_A},kassir2,  # cashier Ali`,
        '',
      ].join('\r\n'),
    );
    expect(parsed.badLines).toEqual([]);
    expect(parsed.rows).toEqual([
      {
        line: 3,
        source: 'cabinet',
        organizationId: null,
        name: 'owner@shop.uz',
        phone: '+998 90 123-45-67',
      },
      { line: 4, source: 'kassa', organizationId: ORG_A, name: 'kassir1', phone: '+998911112233' },
    ]);
  });

  it('reports lines it cannot read instead of guessing', () => {
    const parsed = parsePhoneList(
      [
        'cabinet,owner@shop.uz,+998901234567',
        'pos,,x,+998901234567',
        'kassa,,kassir1,+998901234567',
      ].join('\n'),
    );
    expect(parsed.rows).toEqual([]);
    expect(parsed.badLines.map((b) => b.line)).toEqual([1, 2, 3]);
  });

  it('accepts only full international numbers and never prints one in full', () => {
    expect(normalizeListPhone('+998 (90) 123-45-67')).toBe('+998901234567');
    expect(normalizeListPhone('901234567')).toBeNull();
    expect(normalizeListPhone('998901234567')).toBeNull();
    expect(maskPhone('+998901234567')).toBe('+99890*****67');
  });
});

describe('accounts:migrate - plan', () => {
  it('creates one account and one role per person, and leaves people without a phone waiting', () => {
    const result = plan({
      users: [
        cabinet({ userId: 'c1', login: 'owner@shop.uz' }),
        kassa({ userId: 'h1', username: 'kassir1', fullName: 'Ali Valiyev' }),
        kassa({ userId: 'h2', username: 'kassir2' }),
        kassa({ userId: 'h3', username: 'eski', active: false }),
      ],
      list: `cabinet,,owner@shop.uz,+998901234567\nkassa,${ORG_A},kassir1,+998911112233`,
    });
    expect(result.conflicts).toEqual([]);
    expect(result.actions).toEqual([
      { type: 'create_account', phone: '+998901234567', displayName: 'Administrator' },
      {
        type: 'create_membership',
        phone: '+998901234567',
        kind: 'org_owner',
        organizationId: ORG_A,
        legacyCloudUserId: 'c1',
        legacyHubUserId: null,
      },
      { type: 'create_account', phone: '+998911112233', displayName: 'Ali Valiyev' },
      {
        type: 'create_membership',
        phone: '+998911112233',
        kind: 'org_staff',
        organizationId: ORG_A,
        legacyCloudUserId: null,
        legacyHubUserId: 'h1',
      },
    ]);
    expect(summarizePlan(result)).toEqual({
      accountsToCreate: 2,
      membershipsToCreate: 2,
      membershipsToUpdate: 0,
      alreadyLinked: 0,
      waitingForPhone: 1,
      inactive: 1,
      conflicts: 0,
    });
  });

  it('treats a cabinet user and the kassa user it points at as one person', () => {
    const result = plan({
      users: [
        cabinet({ userId: 'c1', login: 'owner@shop.uz', hubUserId: 'H1' }),
        kassa({ userId: 'h1', username: 'admin', role: 'owner' }),
      ],
      list: 'cabinet,,owner@shop.uz,+998901234567',
    });
    expect(result.actions.filter((a) => a.type === 'create_membership')).toEqual([
      expect.objectContaining({
        kind: 'org_owner',
        legacyCloudUserId: 'c1',
        legacyHubUserId: 'h1',
      }),
    ]);
    expect(result.outcomes).toHaveLength(1);
  });

  it('merges a cabinet user and a kassa user given the same phone and role, keeps two roles when they differ', () => {
    const same = plan({
      users: [
        cabinet({ userId: 'c1', login: 'owner@shop.uz' }),
        kassa({ userId: 'h1', username: 'admin', role: 'owner' }),
        kassa({ userId: 'h2', username: 'kassir', role: 'cashier' }),
      ],
      list: [
        'cabinet,,owner@shop.uz,+998901234567',
        `kassa,${ORG_A},admin,+998901234567`,
        `kassa,${ORG_A},kassir,+998901234567`,
      ].join('\n'),
    });
    // Two kassa users with one phone: nobody can tell which one the person is.
    expect(same.conflicts.map((c) => c.code)).toEqual([
      'phone_shared_in_organization',
      'phone_shared_in_organization',
      'phone_shared_in_organization',
    ]);
    expect(same.actions).toEqual([]);

    const merged = plan({
      users: [
        cabinet({ userId: 'c1', login: 'owner@shop.uz' }),
        kassa({ userId: 'h1', username: 'admin', role: 'owner' }),
      ],
      list: `cabinet,,owner@shop.uz,+998901234567\nkassa,${ORG_A},admin,+998901234567`,
    });
    expect(merged.conflicts).toEqual([]);
    expect(merged.actions).toEqual([
      expect.objectContaining({ type: 'create_account' }),
      expect.objectContaining({
        kind: 'org_owner',
        legacyCloudUserId: 'c1',
        legacyHubUserId: 'h1',
      }),
    ]);

    const twoRoles = plan({
      users: [
        cabinet({ userId: 'c1', login: 'owner@shop.uz' }),
        kassa({ userId: 'h1', username: 'kassir', role: 'cashier' }),
      ],
      list: `cabinet,,owner@shop.uz,+998901234567\nkassa,${ORG_A},kassir,+998901234567`,
    });
    expect(twoRoles.conflicts).toEqual([]);
    expect(twoRoles.actions.map((a) => (a.type === 'create_membership' ? a.kind : a.type))).toEqual(
      ['create_account', 'org_owner', 'org_staff'],
    );
  });

  it('18.11: one number in two organizations is a conflict unless the operator allows it', () => {
    const users = [
      cabinet({ userId: 'c1', login: 'a@shop.uz' }),
      cabinet({ userId: 'c2', login: 'b@shop.uz', organizationId: ORG_B }),
    ];
    const list = 'cabinet,,a@shop.uz,+998901234567\ncabinet,,b@shop.uz,+998901234567';
    const refused = plan({ users, list });
    expect(refused.actions).toEqual([]);
    expect(refused.conflicts.map((c) => [c.code, c.organizationId])).toEqual([
      ['phone_in_several_organizations', ORG_A],
      ['phone_in_several_organizations', ORG_B],
    ]);

    // Planning one organization still sees the collision with the other one.
    const oneOrg = plan({ users, list, onlyOrganizationId: ORG_A });
    expect(oneOrg.actions).toEqual([]);
    expect(oneOrg.conflicts.map((c) => c.organizationId)).toEqual([ORG_A]);

    const allowed = plan({ users, list, allowCrossOrganization: true });
    expect(allowed.conflicts).toEqual([]);
    expect(allowed.actions.map((a) => a.type)).toEqual([
      'create_account',
      'create_membership',
      'create_membership',
    ]);
  });

  it('plans only the chosen organization', () => {
    const result = plan({
      users: [
        cabinet({ userId: 'c1', login: 'a@shop.uz' }),
        cabinet({ userId: 'c2', login: 'b@shop.uz', organizationId: ORG_B }),
      ],
      list: 'cabinet,,a@shop.uz,+998901234567\ncabinet,,b@shop.uz,+998911112233',
      onlyOrganizationId: ORG_B,
    });
    expect(result.outcomes.map((o) => o.organizationId)).toEqual([ORG_B]);
    expect(result.actions).toHaveLength(2);
  });

  it('reports wrong phones, unknown users and two phones for one person', () => {
    const result = plan({
      users: [cabinet({ userId: 'c1', login: 'owner@shop.uz' })],
      list: [
        'cabinet,,owner@shop.uz,901234567',
        'cabinet,,owner@shop.uz,+79001234567',
        'cabinet,,nobody@shop.uz,+998901234567',
        'cabinet,,owner@shop.uz,+998901111111',
        `cabinet,${ORG_A},administrator,+998902222222`,
      ].join('\n'),
    });
    expect(result.conflicts.map((c) => c.code)).toEqual([
      'invalid_phone',
      'phone_not_allowed',
      'unknown_user',
      'several_phones',
    ]);
    expect(result.actions).toEqual([]);
  });

  it('second run: a linked user is left alone, so nothing is created twice', () => {
    const accounts: ExistingAccount[] = [{ id: 'acc-1', phone: '+998901234567', status: 'active' }];
    const result = plan({
      users: [cabinet({ userId: 'c1', login: 'owner@shop.uz' })],
      list: 'cabinet,,owner@shop.uz,+998901234567',
      accounts,
      memberships: [membership({ id: 'm1', legacyCloudUserId: 'c1' })],
    });
    expect(result.actions).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.outcomes.map((o) => o.result)).toEqual(['already_linked']);
  });

  it('a linked user whose list phone differs is a conflict, not a silent phone change', () => {
    const result = plan({
      users: [cabinet({ userId: 'c1', login: 'owner@shop.uz' })],
      list: 'cabinet,,owner@shop.uz,+998911112233',
      accounts: [{ id: 'acc-1', phone: '+998901234567', status: 'active' }],
      memberships: [membership({ id: 'm1', legacyCloudUserId: 'c1' })],
    });
    expect(result.actions).toEqual([]);
    expect(result.conflicts.map((c) => c.code)).toEqual(['linked_to_other_phone']);
  });

  it('uses the account a phone already has, and never a blocked one', () => {
    const users = [cabinet({ userId: 'c1', login: 'owner@shop.uz' })];
    const list = 'cabinet,,owner@shop.uz,+998901234567';
    const reused = plan({
      users,
      list,
      accounts: [{ id: 'acc-1', phone: '+998901234567', status: 'active' }],
    });
    expect(reused.actions.map((a) => a.type)).toEqual(['create_membership']);
    expect(reused.outcomes[0]?.result).toBe('link_existing_account');

    const blocked = plan({
      users,
      list,
      accounts: [{ id: 'acc-1', phone: '+998901234567', status: 'blocked' }],
    });
    expect(blocked.actions).toEqual([]);
    expect(blocked.conflicts.map((c) => c.code)).toEqual(['account_blocked']);
  });

  it('marks a role the person already holds instead of adding a second one', () => {
    const users = [cabinet({ userId: 'c1', login: 'owner@shop.uz' })];
    const list = 'cabinet,,owner@shop.uz,+998901234567';
    const accounts: ExistingAccount[] = [{ id: 'acc-1', phone: '+998901234567', status: 'active' }];
    const adopted = plan({ users, list, accounts, memberships: [membership({ id: 'm1' })] });
    expect(adopted.actions).toEqual([
      {
        type: 'set_legacy_ids',
        membershipId: 'm1',
        legacyCloudUserId: 'c1',
        legacyHubUserId: null,
      },
    ]);

    const taken = plan({
      users,
      list,
      accounts,
      memberships: [membership({ id: 'm1', legacyCloudUserId: 'someone-else' })],
    });
    expect(taken.actions).toEqual([]);
    expect(taken.conflicts.map((c) => c.code)).toEqual(['membership_taken']);
  });

  it('adds the kassa user to a role that was migrated before the two were tied together', () => {
    const result = plan({
      users: [
        cabinet({ userId: 'c1', login: 'owner@shop.uz', hubUserId: 'h1' }),
        kassa({ userId: 'h1', username: 'admin', role: 'owner' }),
      ],
      list: '',
      accounts: [{ id: 'acc-1', phone: '+998901234567', status: 'active' }],
      memberships: [membership({ id: 'm1', legacyCloudUserId: 'c1' })],
    });
    expect(result.actions).toEqual([
      {
        type: 'set_legacy_ids',
        membershipId: 'm1',
        legacyCloudUserId: null,
        legacyHubUserId: 'h1',
      },
    ]);
  });
});
