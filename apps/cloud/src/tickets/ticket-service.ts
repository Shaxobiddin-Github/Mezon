import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type {
  CloudTicketStore,
  NewTicketEvent,
  TicketEventRow,
  TicketPatch,
  TicketQueueFilter,
  TicketRequesterKind,
  TicketRow,
} from '@mezon/db-cloud';
import type { UnixMs } from '@mezon/domain';
import type { TicketPolicy, TicketStatus } from './ticket-settings.js';

export type TicketErrorCode =
  | 'TICKETS_OFF'
  | 'GUEST_TICKETS_OFF'
  | 'TICKET_NOT_FOUND'
  | 'TICKET_TYPE_UNKNOWN'
  | 'TICKET_TYPE_NOT_ALLOWED'
  | 'TICKET_STATUS_UNKNOWN'
  | 'TICKET_CLOSED'
  | 'TOO_MANY_OPEN_TICKETS'
  | 'TOO_MANY_ATTACHMENTS'
  | 'REQUESTER_KIND_NOT_ALLOWED';

export class TicketError extends Error {
  constructor(
    readonly code: TicketErrorCode,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'TicketError';
  }
}

/** A file stored elsewhere (object storage, a chat file id): the ticket keeps only the pointer. */
export interface TicketAttachment {
  readonly ref: string;
  readonly name?: string;
  readonly mime?: string;
  readonly sizeBytes?: number;
}

export type TicketRequester =
  | {
      readonly kind: 'customer' | 'merchant' | 'courier';
      readonly accountId: string;
      readonly name: string | null;
      readonly organizationId: string | null;
    }
  | { readonly kind: 'guest'; readonly name: string; readonly phone: string };

export interface TicketOperator {
  readonly id: string;
  readonly name: string;
}

export interface CreateTicketInput {
  readonly typeKey: string;
  readonly title: string;
  readonly text: string;
  readonly attachments: readonly TicketAttachment[];
  readonly subjectType: string | null;
  readonly subjectId: string | null;
  readonly organizationId: string | null;
}

export interface TicketServiceDeps {
  readonly store: CloudTicketStore;
  readonly policy: () => Promise<TicketPolicy>;
  readonly clock: { nowMs(): UnixMs };
  /** Called after a step is written: the place to hang notifications later. */
  readonly onEvent?: (e: {
    readonly name: 'ticket.created' | 'ticket.replied' | 'ticket.status_changed';
    readonly ticketId: string;
    readonly typeKey: string;
    readonly requesterKind: TicketRequesterKind;
  }) => void;
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const MINUTE_MS = 60_000n;
const HOUR_MS = 3_600_000n;

function newCode(): string {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/**
 * What a status change does to the timers. Time spent waiting for the requester, and time spent
 * closed before a reopening, does not count towards the resolve deadline.
 */
export function statusChangePatch(
  current: TicketRow,
  target: TicketStatus,
  nowMs: bigint,
): TicketPatch {
  const patch: {
    -readonly [K in keyof TicketPatch]: TicketPatch[K];
  } = { statusKey: target.key, statusCategory: target.category };
  const from = current.statusCategory;
  const to = target.category;
  if (from === to) return patch;
  let resolveDue = current.resolveDueMs;
  if (from === 'waiting' && current.slaPausedAtMs !== null) {
    if (resolveDue !== null) resolveDue += nowMs - current.slaPausedAtMs;
    patch.slaPausedAtMs = null;
  }
  if (from === 'closed') {
    if (resolveDue !== null && current.resolvedAtMs !== null) {
      resolveDue += nowMs - current.resolvedAtMs;
    }
    patch.resolvedAtMs = null;
  }
  if (to === 'waiting') patch.slaPausedAtMs = nowMs;
  if (to === 'closed') patch.resolvedAtMs = nowMs;
  if (resolveDue !== current.resolveDueMs) patch.resolveDueMs = resolveDue;
  return patch;
}

/**
 * Complaints and requests: opening, following, answering, assigning. Every step lands in the
 * ticket's journal with its author. Who the caller is has been established by the routes.
 */
export class TicketService {
  constructor(private readonly deps: TicketServiceDeps) {}

  private async activePolicy(): Promise<TicketPolicy> {
    const policy = await this.deps.policy();
    if (!policy.enabled) {
      throw new TicketError('TICKETS_OFF', 404, 'Tickets are switched off');
    }
    return policy;
  }

  private now(): bigint {
    return BigInt(this.deps.clock.nowMs());
  }

  private checkAttachments(policy: TicketPolicy, attachments: readonly TicketAttachment[]) {
    if (attachments.length > policy.maxAttachments) {
      throw new TicketError('TOO_MANY_ATTACHMENTS', 400, 'Too many attachments');
    }
  }

  /** What a client needs to draw the "new ticket" form. */
  async catalog(requesterKind?: TicketRequesterKind) {
    const policy = await this.activePolicy();
    return {
      guestEnabled: policy.guestEnabled,
      maxAttachments: policy.maxAttachments,
      types: policy.types
        .filter(
          (t) =>
            t.active &&
            (requesterKind === undefined ||
              t.requesterKinds.length === 0 ||
              t.requesterKinds.includes(requesterKind)),
        )
        .map((t) => ({ key: t.key, titleUz: t.titleUz, titleRu: t.titleRu })),
      statuses: policy.statuses,
    };
  }

  async create(
    requester: TicketRequester,
    input: CreateTicketInput,
  ): Promise<{ ticket: TicketRow; guestToken: string | null }> {
    const policy = await this.activePolicy();
    if (requester.kind === 'guest' && !policy.guestEnabled) {
      throw new TicketError('GUEST_TICKETS_OFF', 403, 'Sign in to open a ticket');
    }
    const type = policy.types.find((t) => t.key === input.typeKey && t.active);
    if (!type) throw new TicketError('TICKET_TYPE_UNKNOWN', 400, 'Unknown ticket type');
    if (type.requesterKinds.length > 0 && !type.requesterKinds.includes(requester.kind)) {
      throw new TicketError('TICKET_TYPE_NOT_ALLOWED', 403, 'This type is not open to you');
    }
    this.checkAttachments(policy, input.attachments);
    const unclosed = await this.deps.store.countUnclosed(
      requester.kind === 'guest' ? { phone: requester.phone } : { accountId: requester.accountId },
    );
    if (unclosed >= policy.maxOpenPerRequester) {
      throw new TicketError('TOO_MANY_OPEN_TICKETS', 429, 'Too many open tickets');
    }
    const initial = policy.statuses[0];
    if (!initial) throw new TicketError('TICKET_STATUS_UNKNOWN', 500, 'No statuses configured');
    const nowMs = this.deps.clock.nowMs();
    const now = BigInt(nowMs);
    const guestToken = requester.kind === 'guest' ? randomBytes(24).toString('base64url') : null;
    const first: NewTicketEvent = {
      kind: 'created',
      actorKind: 'requester',
      actorId: requester.kind === 'guest' ? null : requester.accountId,
      actorName: requester.name ?? '',
      visibility: 'public',
      body: input.text,
      attachmentsJson: JSON.stringify(input.attachments),
      metaJson: JSON.stringify({ status: initial.key, type: type.key }),
    };
    for (let attempt = 0; ; attempt += 1) {
      try {
        const ticket = await this.deps.store.create(
          {
            code: newCode(),
            requesterKind: requester.kind,
            requesterAccountId: requester.kind === 'guest' ? null : requester.accountId,
            requesterName: requester.name,
            requesterPhone: requester.kind === 'guest' ? requester.phone : null,
            guestTokenHash: guestToken === null ? null : hashToken(guestToken),
            relatedOrganizationId:
              input.organizationId ??
              (requester.kind === 'guest' ? null : requester.organizationId),
            subjectType: input.subjectType,
            subjectId: input.subjectId,
            typeKey: type.key,
            statusKey: initial.key,
            statusCategory: initial.category,
            title: input.title,
            firstResponseDueMs:
              now + BigInt(type.firstResponseMin ?? policy.firstResponseMin) * MINUTE_MS,
            resolveDueMs: now + BigInt(type.resolveMin ?? policy.resolveMin) * MINUTE_MS,
          },
          first,
          nowMs,
        );
        this.deps.onEvent?.({
          name: 'ticket.created',
          ticketId: ticket.id,
          typeKey: ticket.typeKey,
          requesterKind: ticket.requesterKind,
        });
        return { ticket, guestToken };
      } catch (err) {
        // The short code is random; a clash is retried with a new one.
        if (!isUniqueViolation(err) || attempt >= 4) throw err;
      }
    }
  }

  async listMine(accountId: string, limit: number): Promise<TicketRow[]> {
    await this.activePolicy();
    return this.deps.store.listForAccount(accountId, limit);
  }

  /**
   * The ticket as its requester may see it. A ticket of somebody else answers exactly like a
   * missing one, so ids cannot be probed.
   */
  private async ownTicket(
    access: { accountId: string } | { guestToken: string },
    id: string,
  ): Promise<TicketRow> {
    const ticket = await this.deps.store.getById(id);
    const notFound = () => new TicketError('TICKET_NOT_FOUND', 404, 'Ticket not found');
    if (!ticket) throw notFound();
    if ('accountId' in access) {
      if (ticket.requesterAccountId !== access.accountId) throw notFound();
    } else {
      const expected = ticket.guestTokenHash;
      const given = hashToken(access.guestToken);
      if (
        expected === null ||
        expected.length !== given.length ||
        !timingSafeEqual(Buffer.from(expected), Buffer.from(given))
      ) {
        throw notFound();
      }
    }
    return ticket;
  }

  async viewOwn(
    access: { accountId: string } | { guestToken: string },
    id: string,
  ): Promise<{ ticket: TicketRow; events: TicketEventRow[] }> {
    await this.activePolicy();
    const ticket = await this.ownTicket(access, id);
    return { ticket, events: await this.deps.store.listEvents(ticket.id, true) };
  }

  /** A further message from the requester. Answering a waiting or freshly closed ticket reopens it. */
  async requesterMessage(
    access: { accountId: string } | { guestToken: string },
    id: string,
    input: { readonly text: string; readonly attachments: readonly TicketAttachment[] },
  ): Promise<TicketRow> {
    const policy = await this.activePolicy();
    this.checkAttachments(policy, input.attachments);
    const own = await this.ownTicket(access, id);
    const nowMs = this.deps.clock.nowMs();
    const now = BigInt(nowMs);
    const reopenTo = policy.statuses.find((s) => s.category === 'open');
    let refused = false;
    const updated = await this.deps.store.mutate(own.id, nowMs, (current) => {
      const events: NewTicketEvent[] = [
        {
          kind: 'message',
          actorKind: 'requester',
          actorId: current.requesterAccountId,
          actorName: current.requesterName ?? '',
          visibility: 'public',
          body: input.text,
          attachmentsJson: JSON.stringify(input.attachments),
        },
      ];
      let patch: TicketPatch = {};
      if (current.statusCategory !== 'open') {
        const closedTooLong =
          current.statusCategory === 'closed' &&
          (policy.reopenWindowHours === 0 ||
            current.resolvedAtMs === null ||
            now - current.resolvedAtMs > BigInt(policy.reopenWindowHours) * HOUR_MS);
        if (closedTooLong || !reopenTo) {
          refused = true;
          return null;
        }
        patch = statusChangePatch(current, reopenTo, now);
        events.push({
          kind: 'status',
          actorKind: 'system',
          actorId: null,
          actorName: '',
          visibility: 'public',
          body: null,
          metaJson: JSON.stringify({ from: current.statusKey, to: reopenTo.key }),
        });
      }
      return { patch, events };
    });
    if (refused || !updated) {
      throw new TicketError('TICKET_CLOSED', 409, 'The ticket is closed; open a new one');
    }
    this.deps.onEvent?.({
      name: 'ticket.replied',
      ticketId: updated.id,
      typeKey: updated.typeKey,
      requesterKind: updated.requesterKind,
    });
    return updated;
  }

  // ---------------------------------------------------------------- operator side

  async queue(filter: TicketQueueFilter): Promise<TicketRow[]> {
    await this.activePolicy();
    return this.deps.store.listQueue(filter);
  }

  async viewAsOperator(id: string): Promise<{ ticket: TicketRow; events: TicketEventRow[] }> {
    await this.activePolicy();
    const ticket = await this.deps.store.getById(id);
    if (!ticket) throw new TicketError('TICKET_NOT_FOUND', 404, 'Ticket not found');
    return { ticket, events: await this.deps.store.listEvents(ticket.id, false) };
  }

  private statusOrThrow(policy: TicketPolicy, key: string): TicketStatus {
    const status = policy.statuses.find((s) => s.key === key);
    if (!status) throw new TicketError('TICKET_STATUS_UNKNOWN', 400, 'Unknown status');
    return status;
  }

  /**
   * An operator's answer (seen by the requester) or internal note (staff only), optionally with
   * a status change in the same step. The first public answer stops the first-response timer,
   * and a ticket nobody owns goes to the operator who answered.
   */
  async operatorReply(
    operator: TicketOperator,
    id: string,
    input: {
      readonly text: string;
      readonly attachments: readonly TicketAttachment[];
      readonly internal: boolean;
      readonly statusKey?: string;
    },
  ): Promise<TicketRow> {
    const policy = await this.activePolicy();
    this.checkAttachments(policy, input.attachments);
    const target =
      input.statusKey === undefined ? null : this.statusOrThrow(policy, input.statusKey);
    const nowMs = this.deps.clock.nowMs();
    const now = BigInt(nowMs);
    const by = { actorKind: 'operator' as const, actorId: operator.id, actorName: operator.name };
    const updated = await this.deps.store.mutate(id, nowMs, (current) => {
      const events: NewTicketEvent[] = [
        {
          ...by,
          kind: input.internal ? 'note' : 'message',
          visibility: input.internal ? 'internal' : 'public',
          body: input.text,
          attachmentsJson: JSON.stringify(input.attachments),
        },
      ];
      let patch: TicketPatch = {};
      if (!input.internal && current.firstRespondedAtMs === null) {
        patch = { ...patch, firstRespondedAtMs: now };
      }
      if (!input.internal && current.assigneeId === null) {
        patch = { ...patch, assigneeId: operator.id, assigneeName: operator.name };
        events.push({
          ...by,
          kind: 'assigned',
          visibility: 'internal',
          body: null,
          metaJson: JSON.stringify({ from: null, to: operator.id, toName: operator.name }),
        });
      }
      if (target && target.key !== current.statusKey) {
        patch = { ...patch, ...statusChangePatch(current, target, now) };
        events.push({
          ...by,
          kind: 'status',
          visibility: 'public',
          body: null,
          metaJson: JSON.stringify({ from: current.statusKey, to: target.key }),
        });
      }
      return { patch, events };
    });
    if (!updated) throw new TicketError('TICKET_NOT_FOUND', 404, 'Ticket not found');
    if (!input.internal) {
      this.deps.onEvent?.({
        name: 'ticket.replied',
        ticketId: updated.id,
        typeKey: updated.typeKey,
        requesterKind: updated.requesterKind,
      });
    }
    return updated;
  }

  async setStatus(
    operator: TicketOperator,
    id: string,
    input: { readonly statusKey: string; readonly note: string | null },
  ): Promise<TicketRow> {
    const policy = await this.activePolicy();
    const target = this.statusOrThrow(policy, input.statusKey);
    const nowMs = this.deps.clock.nowMs();
    const updated = await this.deps.store.mutate(id, nowMs, (current) => {
      if (current.statusKey === target.key) return null;
      return {
        patch: statusChangePatch(current, target, BigInt(nowMs)),
        events: [
          {
            kind: 'status',
            actorKind: 'operator',
            actorId: operator.id,
            actorName: operator.name,
            visibility: 'public',
            body: input.note,
            metaJson: JSON.stringify({ from: current.statusKey, to: target.key }),
          },
        ],
      };
    });
    if (!updated) throw new TicketError('TICKET_NOT_FOUND', 404, 'Ticket not found');
    this.deps.onEvent?.({
      name: 'ticket.status_changed',
      ticketId: updated.id,
      typeKey: updated.typeKey,
      requesterKind: updated.requesterKind,
    });
    return updated;
  }

  /** Gives the ticket to a staff member, or back to the common queue with `null`. */
  async assign(
    operator: TicketOperator,
    id: string,
    assignee: TicketOperator | null,
  ): Promise<TicketRow> {
    await this.activePolicy();
    const updated = await this.deps.store.mutate(id, this.deps.clock.nowMs(), (current) => {
      if (current.assigneeId === (assignee?.id ?? null)) return null;
      return {
        patch: { assigneeId: assignee?.id ?? null, assigneeName: assignee?.name ?? null },
        events: [
          {
            kind: 'assigned',
            actorKind: 'operator',
            actorId: operator.id,
            actorName: operator.name,
            visibility: 'internal',
            body: null,
            metaJson: JSON.stringify({
              from: current.assigneeId,
              to: assignee?.id ?? null,
              toName: assignee?.name ?? null,
            }),
          },
        ],
      };
    });
    if (!updated) throw new TicketError('TICKET_NOT_FOUND', 404, 'Ticket not found');
    return updated;
  }

  nowMs(): bigint {
    return this.now();
  }
}
