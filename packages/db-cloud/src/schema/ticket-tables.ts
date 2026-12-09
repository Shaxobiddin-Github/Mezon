import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgBigint, pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

/**
 * Complaints and requests (specification 11.4). One row per ticket, opened by a customer, a
 * merchant, a courier or a guest. Types and statuses are settings, so the table keeps their keys
 * as plain text; only the status category is fixed, because the service timers depend on it.
 */
export const supportTickets = cloudSchemaRegistry.defineTable(
  { name: 'support_tickets', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    /** Short code a person can read out on the phone. */
    code: text('code').notNull(),
    requesterKind: text('requester_kind').notNull(),
    /** Unified account of the requester; NULL for a guest. */
    requesterAccountId: pgUuidV7('requester_account_id'),
    requesterName: text('requester_name'),
    /** Contact number of a guest (an account's number lives on the account). */
    requesterPhone: text('requester_phone'),
    /** sha256 of the secret a guest follows the ticket with. */
    guestTokenHash: text('guest_token_hash'),
    relatedOrganizationId: pgUuidV7('related_organization_id'),
    /** What the ticket is about, by reference: `order` + id, `payment` + id, ... */
    subjectType: text('subject_type'),
    subjectId: text('subject_id'),
    typeKey: text('type_key').notNull(),
    statusKey: text('status_key').notNull(),
    statusCategory: text('status_category').notNull(),
    title: text('title').notNull(),
    /** Platform staff member who owns the ticket. */
    assigneeId: text('assignee_id'),
    assigneeName: text('assignee_name'),
    firstResponseDueMs: pgBigint('first_response_due_ms'),
    resolveDueMs: pgBigint('resolve_due_ms'),
    firstRespondedAtMs: pgBigint('first_responded_at_ms'),
    resolvedAtMs: pgBigint('resolved_at_ms'),
    /** Set while the ticket waits for the requester: the resolve timer stands still. */
    slaPausedAtMs: pgBigint('sla_paused_at_ms'),
    lastActivityAtMs: pgBigint('last_activity_at_ms').notNull(),
  }),
  (self) => [
    uniqueIndex('uidx_support_tickets_code').on(self.code),
    index('idx_support_tickets_requester').on(self.requesterAccountId, self.lastActivityAtMs),
    index('idx_support_tickets_queue').on(self.statusCategory, self.lastActivityAtMs),
    index('idx_support_tickets_assignee').on(self.assigneeId, self.statusCategory),
    check(
      'chk_support_tickets_requester_kind',
      sql`${self.requesterKind} IN ('customer', 'merchant', 'courier', 'guest')`,
    ),
    check(
      'chk_support_tickets_status_category',
      sql`${self.statusCategory} IN ('open', 'waiting', 'closed')`,
    ),
    check(
      'chk_support_tickets_guest',
      sql`(${self.requesterKind} = 'guest') = (${self.requesterAccountId} IS NULL)`,
    ),
  ],
);

/**
 * Journal of a ticket: every message, internal note, status change and assignment, with its
 * author and time. Rows are only ever added. Attachments are references to files stored
 * elsewhere (`attachments_json`), never the files themselves.
 */
export const supportTicketEvents = cloudSchemaRegistry.defineTable(
  { name: 'support_ticket_events', tableClass: 'LOCAL', tenantScope: 'none' },
  (common) => ({
    ...common,
    ticketId: pgUuidV7('ticket_id').notNull(),
    kind: text('kind').notNull(),
    actorKind: text('actor_kind').notNull(),
    actorId: text('actor_id'),
    actorName: text('actor_name').notNull(),
    /** `internal` rows are never shown to the requester. */
    visibility: text('visibility').notNull(),
    body: text('body'),
    attachmentsJson: text('attachments_json').notNull().default('[]'),
    /** Small JSON object: `{from, to}` of a status change or an assignment. */
    metaJson: text('meta_json').notNull().default('{}'),
  }),
  (self) => [
    index('idx_support_ticket_events_ticket').on(self.ticketId, self.createdAtMs),
    check(
      'chk_support_ticket_events_kind',
      sql`${self.kind} IN ('created', 'message', 'note', 'status', 'assigned')`,
    ),
    check(
      'chk_support_ticket_events_actor',
      sql`${self.actorKind} IN ('requester', 'operator', 'system')`,
    ),
    check(
      'chk_support_ticket_events_visibility',
      sql`${self.visibility} IN ('public', 'internal')`,
    ),
  ],
);
