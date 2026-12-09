import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';

export type TicketRequesterKind = 'customer' | 'merchant' | 'courier' | 'guest';
export type TicketStatusCategory = 'open' | 'waiting' | 'closed';
export type TicketEventKind = 'created' | 'message' | 'note' | 'status' | 'assigned';
export type TicketActorKind = 'requester' | 'operator' | 'system';
export type TicketVisibility = 'public' | 'internal';

export interface TicketRow {
  readonly id: string;
  readonly code: string;
  readonly requesterKind: TicketRequesterKind;
  readonly requesterAccountId: string | null;
  readonly requesterName: string | null;
  readonly requesterPhone: string | null;
  readonly guestTokenHash: string | null;
  readonly relatedOrganizationId: string | null;
  readonly subjectType: string | null;
  readonly subjectId: string | null;
  readonly typeKey: string;
  readonly statusKey: string;
  readonly statusCategory: TicketStatusCategory;
  readonly title: string;
  readonly assigneeId: string | null;
  readonly assigneeName: string | null;
  readonly firstResponseDueMs: bigint | null;
  readonly resolveDueMs: bigint | null;
  readonly firstRespondedAtMs: bigint | null;
  readonly resolvedAtMs: bigint | null;
  readonly slaPausedAtMs: bigint | null;
  readonly lastActivityAtMs: bigint;
  readonly createdAtMs: bigint;
}

export interface TicketEventRow {
  readonly id: string;
  readonly ticketId: string;
  readonly kind: TicketEventKind;
  readonly actorKind: TicketActorKind;
  readonly actorId: string | null;
  readonly actorName: string;
  readonly visibility: TicketVisibility;
  readonly body: string | null;
  readonly attachmentsJson: string;
  readonly metaJson: string;
  readonly createdAtMs: bigint;
}

export interface NewTicketEvent {
  readonly kind: TicketEventKind;
  readonly actorKind: TicketActorKind;
  readonly actorId: string | null;
  readonly actorName: string;
  readonly visibility: TicketVisibility;
  readonly body: string | null;
  readonly attachmentsJson?: string;
  readonly metaJson?: string;
}

export interface NewTicket {
  readonly code: string;
  readonly requesterKind: TicketRequesterKind;
  readonly requesterAccountId: string | null;
  readonly requesterName: string | null;
  readonly requesterPhone: string | null;
  readonly guestTokenHash: string | null;
  readonly relatedOrganizationId: string | null;
  readonly subjectType: string | null;
  readonly subjectId: string | null;
  readonly typeKey: string;
  readonly statusKey: string;
  readonly statusCategory: TicketStatusCategory;
  readonly title: string;
  readonly firstResponseDueMs: bigint | null;
  readonly resolveDueMs: bigint | null;
}

/** The columns a later step may change. `undefined` leaves a column as it is. */
export interface TicketPatch {
  readonly statusKey?: string;
  readonly statusCategory?: TicketStatusCategory;
  readonly assigneeId?: string | null;
  readonly assigneeName?: string | null;
  readonly resolveDueMs?: bigint | null;
  readonly firstRespondedAtMs?: bigint | null;
  readonly resolvedAtMs?: bigint | null;
  readonly slaPausedAtMs?: bigint | null;
}

export interface TicketQueueFilter {
  readonly statusKey?: string;
  readonly statusCategory?: TicketStatusCategory;
  readonly typeKey?: string;
  readonly requesterKind?: TicketRequesterKind;
  /** A staff id, or `none` for tickets nobody has taken. */
  readonly assignee?: string;
  readonly organizationId?: string;
  /** Ticket code or requester phone, exact. */
  readonly search?: string;
  /** Only tickets with a missed deadline at this moment. */
  readonly overdueAtMs?: UnixMs;
  /** Page: tickets with earlier activity than this. */
  readonly beforeMs?: UnixMs;
  readonly limit: number;
}

interface TicketSqlRow {
  id: string;
  code: string;
  requester_kind: TicketRequesterKind;
  requester_account_id: string | null;
  requester_name: string | null;
  requester_phone: string | null;
  guest_token_hash: string | null;
  related_organization_id: string | null;
  subject_type: string | null;
  subject_id: string | null;
  type_key: string;
  status_key: string;
  status_category: TicketStatusCategory;
  title: string;
  assignee_id: string | null;
  assignee_name: string | null;
  first_response_due_ms: string | null;
  resolve_due_ms: string | null;
  first_responded_at_ms: string | null;
  resolved_at_ms: string | null;
  sla_paused_at_ms: string | null;
  last_activity_at_ms: string;
  created_at_ms: string;
}

interface EventSqlRow {
  id: string;
  ticket_id: string;
  kind: TicketEventKind;
  actor_kind: TicketActorKind;
  actor_id: string | null;
  actor_name: string;
  visibility: TicketVisibility;
  body: string | null;
  attachments_json: string;
  meta_json: string;
  created_at_ms: string;
}

const TICKET_COLUMNS = `id, code, requester_kind, requester_account_id, requester_name,
  requester_phone, guest_token_hash, related_organization_id, subject_type, subject_id, type_key,
  status_key, status_category, title, assignee_id, assignee_name, first_response_due_ms,
  resolve_due_ms, first_responded_at_ms, resolved_at_ms, sla_paused_at_ms, last_activity_at_ms,
  created_at_ms`;

const EVENT_COLUMNS = `id, ticket_id, kind, actor_kind, actor_id, actor_name, visibility, body,
  attachments_json, meta_json, created_at_ms`;

const bigOrNull = (v: string | null): bigint | null => (v === null ? null : BigInt(v));

function toTicket(r: TicketSqlRow): TicketRow {
  return {
    id: r.id,
    code: r.code,
    requesterKind: r.requester_kind,
    requesterAccountId: r.requester_account_id,
    requesterName: r.requester_name,
    requesterPhone: r.requester_phone,
    guestTokenHash: r.guest_token_hash,
    relatedOrganizationId: r.related_organization_id,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    typeKey: r.type_key,
    statusKey: r.status_key,
    statusCategory: r.status_category,
    title: r.title,
    assigneeId: r.assignee_id,
    assigneeName: r.assignee_name,
    firstResponseDueMs: bigOrNull(r.first_response_due_ms),
    resolveDueMs: bigOrNull(r.resolve_due_ms),
    firstRespondedAtMs: bigOrNull(r.first_responded_at_ms),
    resolvedAtMs: bigOrNull(r.resolved_at_ms),
    slaPausedAtMs: bigOrNull(r.sla_paused_at_ms),
    lastActivityAtMs: BigInt(r.last_activity_at_ms),
    createdAtMs: BigInt(r.created_at_ms),
  };
}

function toEvent(r: EventSqlRow): TicketEventRow {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    kind: r.kind,
    actorKind: r.actor_kind,
    actorId: r.actor_id,
    actorName: r.actor_name,
    visibility: r.visibility,
    body: r.body,
    attachmentsJson: r.attachments_json,
    metaJson: r.meta_json,
    createdAtMs: BigInt(r.created_at_ms),
  };
}

const PATCH_COLUMNS: Record<keyof TicketPatch, string> = {
  statusKey: 'status_key',
  statusCategory: 'status_category',
  assigneeId: 'assignee_id',
  assigneeName: 'assignee_name',
  resolveDueMs: 'resolve_due_ms',
  firstRespondedAtMs: 'first_responded_at_ms',
  resolvedAtMs: 'resolved_at_ms',
  slaPausedAtMs: 'sla_paused_at_ms',
};

/**
 * Storage of complaints and requests. Platform data (no tenant context): who may see or change a
 * ticket is decided by the caller. The journal is append-only: this class has no way to change
 * or remove an event.
 */
export class CloudTicketStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  private async insertEvent(
    db: pg.Pool | pg.PoolClient,
    ticketId: string,
    event: NewTicketEvent,
    nowMs: UnixMs,
  ): Promise<TicketEventRow> {
    const res = await db.query<EventSqlRow>(
      `INSERT INTO support_ticket_events (id, created_at_ms, updated_at_ms, ticket_id, kind,
              actor_kind, actor_id, actor_name, visibility, body, attachments_json, meta_json)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${EVENT_COLUMNS}`,
      [
        this.nextId(),
        nowMs,
        ticketId,
        event.kind,
        event.actorKind,
        event.actorId,
        event.actorName,
        event.visibility,
        event.body,
        event.attachmentsJson ?? '[]',
        event.metaJson ?? '{}',
      ],
    );
    return toEvent(res.rows[0]);
  }

  private async inTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Opens a ticket together with its first journal entry. */
  async create(ticket: NewTicket, first: NewTicketEvent, nowMs: UnixMs): Promise<TicketRow> {
    return this.inTransaction(async (client) => {
      const res = await client.query<TicketSqlRow>(
        `INSERT INTO support_tickets (id, created_at_ms, updated_at_ms, code, requester_kind,
                requester_account_id, requester_name, requester_phone, guest_token_hash,
                related_organization_id, subject_type, subject_id, type_key, status_key,
                status_category, title, first_response_due_ms, resolve_due_ms, last_activity_at_ms)
         VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $2)
         RETURNING ${TICKET_COLUMNS}`,
        [
          this.nextId(),
          nowMs,
          ticket.code,
          ticket.requesterKind,
          ticket.requesterAccountId,
          ticket.requesterName,
          ticket.requesterPhone,
          ticket.guestTokenHash,
          ticket.relatedOrganizationId,
          ticket.subjectType,
          ticket.subjectId,
          ticket.typeKey,
          ticket.statusKey,
          ticket.statusCategory,
          ticket.title,
          ticket.firstResponseDueMs,
          ticket.resolveDueMs,
        ],
      );
      const row = toTicket(res.rows[0]);
      await this.insertEvent(client, row.id, first, nowMs);
      return row;
    });
  }

  async getById(id: string): Promise<TicketRow | null> {
    const res = await this.pool.query<TicketSqlRow>(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE id = $1::uuid`,
      [id],
    );
    return res.rows[0] ? toTicket(res.rows[0]) : null;
  }

  /**
   * One step on a ticket: the row is locked, `decide` looks at its current state and answers
   * with the change and the journal entries, and both are written together. Returning `null`
   * from `decide` changes nothing.
   */
  async mutate(
    id: string,
    nowMs: UnixMs,
    decide: (
      current: TicketRow,
    ) => { readonly patch: TicketPatch; readonly events: readonly NewTicketEvent[] } | null,
  ): Promise<TicketRow | null> {
    return this.inTransaction(async (client) => {
      const found = await client.query<TicketSqlRow>(
        `SELECT ${TICKET_COLUMNS} FROM support_tickets WHERE id = $1::uuid FOR UPDATE`,
        [id],
      );
      if (!found.rows[0]) return null;
      const current = toTicket(found.rows[0]);
      const step = decide(current);
      if (step === null) return current;
      const sets = ['updated_at_ms = $2', 'last_activity_at_ms = $2'];
      const values: unknown[] = [id, nowMs];
      for (const [field, column] of Object.entries(PATCH_COLUMNS)) {
        const value = step.patch[field as keyof TicketPatch];
        if (value === undefined) continue;
        values.push(value);
        sets.push(`${column} = $${String(values.length)}`);
      }
      const updated = await client.query<TicketSqlRow>(
        `UPDATE support_tickets SET ${sets.join(', ')} WHERE id = $1::uuid
         RETURNING ${TICKET_COLUMNS}`,
        values,
      );
      for (const event of step.events) {
        await this.insertEvent(client, id, event, nowMs);
      }
      return toTicket(updated.rows[0]);
    });
  }

  async listEvents(ticketId: string, publicOnly: boolean): Promise<TicketEventRow[]> {
    const res = await this.pool.query<EventSqlRow>(
      `SELECT ${EVENT_COLUMNS} FROM support_ticket_events
        WHERE ticket_id = $1::uuid AND ($2::boolean = false OR visibility = 'public')
        ORDER BY created_at_ms, id`,
      [ticketId, publicOnly],
    );
    return res.rows.map(toEvent);
  }

  async listForAccount(accountId: string, limit: number): Promise<TicketRow[]> {
    const res = await this.pool.query<TicketSqlRow>(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets
        WHERE requester_account_id = $1::uuid
        ORDER BY last_activity_at_ms DESC, id DESC LIMIT $2`,
      [accountId, limit],
    );
    return res.rows.map(toTicket);
  }

  /** Tickets of one requester that are not closed (an account, or a guest's phone). */
  async countUnclosed(requester: { accountId: string } | { phone: string }): Promise<number> {
    const res =
      'accountId' in requester
        ? await this.pool.query<{ n: string }>(
            `SELECT count(*) AS n FROM support_tickets
              WHERE requester_account_id = $1::uuid AND status_category <> 'closed'`,
            [requester.accountId],
          )
        : await this.pool.query<{ n: string }>(
            `SELECT count(*) AS n FROM support_tickets
              WHERE requester_kind = 'guest' AND requester_phone = $1
                AND status_category <> 'closed'`,
            [requester.phone],
          );
    return Number(res.rows[0]?.n ?? 0);
  }

  /** The operators' queue, most recent activity first. */
  async listQueue(filter: TicketQueueFilter): Promise<TicketRow[]> {
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (clause: (placeholder: string) => string, value: unknown) => {
      values.push(value);
      where.push(clause(`$${String(values.length)}`));
    };
    if (filter.statusKey !== undefined) add((p) => `status_key = ${p}`, filter.statusKey);
    if (filter.statusCategory !== undefined) {
      add((p) => `status_category = ${p}`, filter.statusCategory);
    }
    if (filter.typeKey !== undefined) add((p) => `type_key = ${p}`, filter.typeKey);
    if (filter.requesterKind !== undefined) {
      add((p) => `requester_kind = ${p}`, filter.requesterKind);
    }
    if (filter.assignee === 'none') where.push('assignee_id IS NULL');
    else if (filter.assignee !== undefined) add((p) => `assignee_id = ${p}`, filter.assignee);
    if (filter.organizationId !== undefined) {
      add((p) => `related_organization_id = ${p}::uuid`, filter.organizationId);
    }
    if (filter.search !== undefined) {
      add((p) => `(code = upper(${p}) OR requester_phone = ${p})`, filter.search);
    }
    if (filter.overdueAtMs !== undefined) {
      add(
        (p) => `status_category <> 'closed' AND (
          (first_responded_at_ms IS NULL AND first_response_due_ms < ${p})
          OR (sla_paused_at_ms IS NULL AND resolve_due_ms < ${p}))`,
        filter.overdueAtMs,
      );
    }
    if (filter.beforeMs !== undefined) add((p) => `last_activity_at_ms < ${p}`, filter.beforeMs);
    values.push(filter.limit);
    const res = await this.pool.query<TicketSqlRow>(
      `SELECT ${TICKET_COLUMNS} FROM support_tickets
        ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY last_activity_at_ms DESC, id DESC LIMIT $${String(values.length)}`,
      values,
    );
    return res.rows.map(toTicket);
  }
}
