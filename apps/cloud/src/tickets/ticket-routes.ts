import type { TicketEventRow, TicketRow } from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerAsyncHookHandler,
} from 'fastify';
import { z } from 'zod';
import {
  type TicketAttachment,
  TicketError,
  type TicketOperator,
  type TicketRequester,
  type TicketService,
} from './ticket-service.js';

/** The signed-in unified account, as far as tickets need it. */
export interface TicketAccount {
  readonly accountId: string;
  readonly name: string | null;
  readonly memberships: ReadonlyArray<{
    readonly kind: string;
    readonly status: string;
    readonly organizationId: string | null;
  }>;
}

export interface TicketRoutesDeps {
  readonly service: TicketService;
  readonly clock: { nowMs(): UnixMs };
  /** Who is asking, from the bearer token; `null` when nobody is signed in. */
  readonly resolveAccount: (req: FastifyRequest) => Promise<TicketAccount | null>;
  /**
   * Operator side (platform staff). Absent when the platform panel is not configured: then
   * there are no operator routes at all.
   */
  readonly operator?: {
    readonly preHandler: preHandlerAsyncHookHandler;
    readonly of: (req: FastifyRequest) => TicketOperator;
    readonly findStaff: (id: string) => Promise<TicketOperator | null>;
  };
  /** Guest tickets per address per hour (the per-phone limit is a setting). */
  readonly guestCreatePerHourPerIp?: number;
}

const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const KEY = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);
const TEXT = z.string().trim().min(1).max(4000);

const AttachmentSchema = z.strictObject({
  /** Pointer to a file kept elsewhere; never the file itself. */
  ref: z.string().trim().min(1).max(500),
  name: z.string().trim().min(1).max(200).optional(),
  mime: z.string().trim().min(1).max(100).optional(),
  sizeBytes: z.number().int().min(0).max(1_000_000_000).optional(),
});
const Attachments = z.array(AttachmentSchema).max(20).default([]);

const CreateFields = {
  typeKey: KEY,
  title: z.string().trim().min(3).max(200),
  text: TEXT,
  attachments: Attachments,
  subjectType: KEY.optional(),
  subjectId: z.string().trim().min(1).max(100).optional(),
};
const CreateBody = z.strictObject({
  ...CreateFields,
  /** In which role the account writes; a customer unless said otherwise. */
  as: z.enum(['customer', 'merchant', 'courier']).default('customer'),
  organizationId: UUID.optional(),
});
const GuestCreateBody = z.strictObject({
  ...CreateFields,
  name: z.string().trim().min(2).max(80),
  phone: z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s()-]/g, ''))
    .pipe(z.string().regex(/^\+[1-9][0-9]{7,14}$/)),
});
const MessageBody = z.strictObject({ text: TEXT, attachments: Attachments });
const ReplyBody = z.strictObject({
  text: TEXT,
  attachments: Attachments,
  /** A note for staff only; the requester never sees it. */
  internal: z.boolean().default(false),
  statusKey: KEY.optional(),
});
const StatusBody = z.strictObject({
  statusKey: KEY,
  note: z.string().trim().min(1).max(1000).optional(),
});
const AssignBody = z.strictObject({
  /** `me`, `none` (back to the common queue) or a staff member's id. */
  assignee: z.union([z.literal('me'), z.literal('none'), z.string().trim().min(1).max(100)]),
});
const QueueQuery = z.strictObject({
  status: KEY.optional(),
  category: z.enum(['open', 'waiting', 'closed']).optional(),
  type: KEY.optional(),
  requesterKind: z.enum(['customer', 'merchant', 'courier', 'guest']).optional(),
  assignee: z.string().trim().min(1).max(100).optional(),
  organizationId: UUID.optional(),
  search: z.string().trim().min(3).max(40).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const MERCHANT_KINDS = new Set(['org_owner', 'branch_manager', 'org_staff']);
const COURIER_KINDS = new Set(['org_courier', 'driver', 'fleet_owner']);

const num = (v: bigint | null): number | null => (v === null ? null : Number(v));

function parseJson<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

function eventDto(e: TicketEventRow) {
  return {
    id: e.id,
    kind: e.kind,
    actorKind: e.actorKind,
    actorName: e.actorName,
    visibility: e.visibility,
    text: e.body,
    attachments: parseJson<TicketAttachment[]>(e.attachmentsJson, []),
    meta: parseJson<Record<string, unknown>>(e.metaJson, {}),
    atMs: Number(e.createdAtMs),
  };
}

/** What the requester sees: no staff names of owners, no deadlines. */
function ownTicketDto(t: TicketRow) {
  return {
    id: t.id,
    code: t.code,
    typeKey: t.typeKey,
    statusKey: t.statusKey,
    statusCategory: t.statusCategory,
    title: t.title,
    subjectType: t.subjectType,
    subjectId: t.subjectId,
    createdAtMs: Number(t.createdAtMs),
    lastActivityAtMs: Number(t.lastActivityAtMs),
    resolvedAtMs: num(t.resolvedAtMs),
  };
}

function operatorTicketDto(t: TicketRow, nowMs: bigint) {
  const active = t.statusCategory !== 'closed';
  return {
    ...ownTicketDto(t),
    requester: {
      kind: t.requesterKind,
      accountId: t.requesterAccountId,
      name: t.requesterName,
      phone: t.requesterPhone,
    },
    organizationId: t.relatedOrganizationId,
    assignee: t.assigneeId === null ? null : { id: t.assigneeId, name: t.assigneeName },
    sla: {
      firstResponseDueMs: num(t.firstResponseDueMs),
      firstRespondedAtMs: num(t.firstRespondedAtMs),
      resolveDueMs: num(t.resolveDueMs),
      paused: t.slaPausedAtMs !== null,
      firstResponseBreached:
        t.firstResponseDueMs !== null &&
        (t.firstRespondedAtMs ?? (active ? nowMs : t.firstResponseDueMs)) > t.firstResponseDueMs,
      resolveBreached:
        t.resolveDueMs !== null &&
        t.slaPausedAtMs === null &&
        (t.resolvedAtMs ?? nowMs) > t.resolveDueMs,
    },
  };
}

/**
 * Complaints and requests (specification 11.4).
 *
 * Requester side, `/api/v1/tickets`: any signed-in account in the role it holds, and a guest
 * with a phone number when that is switched on. Operator side, `/api/v1/platform/tickets`:
 * platform staff. Everything answers 404 `TICKETS_OFF` until the module is switched on.
 */
export function registerTicketRoutes(app: FastifyInstance, deps: TicketRoutesDeps): void {
  const { service, clock } = deps;
  const BASE = '/api/v1/tickets';

  const badRequest = (reply: FastifyReply, error: z.ZodError) =>
    reply.code(400).send({ error: 'Validation Error', details: z.flattenError(error) });

  /** Runs the handler and turns a TicketError into its HTTP answer. */
  const handle =
    <TReq extends FastifyRequest>(fn: (req: TReq, reply: FastifyReply) => Promise<unknown>) =>
    async (req: TReq, reply: FastifyReply): Promise<unknown> => {
      try {
        return await fn(req, reply);
      } catch (err) {
        if (err instanceof TicketError) {
          return reply
            .code(err.statusCode)
            .send({ error: 'Ticket Error', code: err.code, message: err.message });
        }
        throw err;
      }
    };

  const unauthorized = (reply: FastifyReply) =>
    reply.code(401).send({ error: 'Unauthorized', message: 'Authentication required' });

  const ticketId = (req: FastifyRequest): string | null => {
    const parsed = UUID.safeParse((req.params as { id?: string }).id);
    return parsed.success ? parsed.data.toLowerCase() : null;
  };
  const notFound = (reply: FastifyReply) =>
    reply.code(404).send({ error: 'Ticket Error', code: 'TICKET_NOT_FOUND' });

  /** Checks that the account really holds the role it writes in. */
  const requesterOf = (
    account: TicketAccount,
    as: 'customer' | 'merchant' | 'courier',
    organizationId: string | undefined,
  ): TicketRequester => {
    if (as === 'customer') {
      return {
        kind: 'customer',
        accountId: account.accountId,
        name: account.name,
        organizationId: null,
      };
    }
    const kinds = as === 'merchant' ? MERCHANT_KINDS : COURIER_KINDS;
    const membership = account.memberships.find(
      (m) =>
        kinds.has(m.kind) &&
        m.status === 'active' &&
        (organizationId === undefined || m.organizationId === organizationId.toLowerCase()),
    );
    if (!membership) {
      throw new TicketError('REQUESTER_KIND_NOT_ALLOWED', 403, 'You do not hold this role');
    }
    return {
      kind: as,
      accountId: account.accountId,
      name: account.name,
      organizationId: membership.organizationId,
    };
  };

  // ------------------------------------------------------------------ requester side

  app.get(
    `${BASE}/catalog`,
    handle(async (_req, reply) => reply.code(200).send(await service.catalog())),
  );

  app.post(
    BASE,
    handle(async (req, reply) => {
      const account = await deps.resolveAccount(req);
      if (!account) return unauthorized(reply);
      const body = CreateBody.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const b = body.data;
      const requester = requesterOf(account, b.as, b.organizationId);
      const { ticket } = await service.create(requester, {
        typeKey: b.typeKey,
        title: b.title,
        text: b.text,
        attachments: b.attachments,
        subjectType: b.subjectType ?? null,
        subjectId: b.subjectId ?? null,
        // A customer may point at the shop the ticket is about; staff write for their own.
        organizationId: b.as === 'customer' ? (b.organizationId?.toLowerCase() ?? null) : null,
      });
      return reply.code(201).send({ ticket: ownTicketDto(ticket) });
    }),
  );

  app.get(
    BASE,
    handle(async (req, reply) => {
      const account = await deps.resolveAccount(req);
      if (!account) return unauthorized(reply);
      const rows = await service.listMine(account.accountId, 100);
      return reply.code(200).send({ tickets: rows.map(ownTicketDto) });
    }),
  );

  app.get(
    `${BASE}/:id`,
    handle(async (req, reply) => {
      const account = await deps.resolveAccount(req);
      if (!account) return unauthorized(reply);
      const id = ticketId(req);
      if (id === null) return notFound(reply);
      const { ticket, events } = await service.viewOwn({ accountId: account.accountId }, id);
      return reply.code(200).send({ ticket: ownTicketDto(ticket), events: events.map(eventDto) });
    }),
  );

  app.post(
    `${BASE}/:id/messages`,
    handle(async (req, reply) => {
      const account = await deps.resolveAccount(req);
      if (!account) return unauthorized(reply);
      const id = ticketId(req);
      if (id === null) return notFound(reply);
      const body = MessageBody.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const ticket = await service.requesterMessage(
        { accountId: account.accountId },
        id,
        body.data,
      );
      return reply.code(201).send({ ticket: ownTicketDto(ticket) });
    }),
  );

  // Guests: no account, so the ticket is followed with the secret returned once at creation.
  const guestToken = (req: FastifyRequest): string | null => {
    const header = req.headers['x-ticket-token'];
    return typeof header === 'string' && header.length >= 16 && header.length <= 200
      ? header
      : null;
  };

  app.post(
    `${BASE}/guest`,
    { config: { rateLimit: { max: deps.guestCreatePerHourPerIp ?? 10, timeWindow: '1 hour' } } },
    handle(async (req, reply) => {
      const body = GuestCreateBody.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const b = body.data;
      const { ticket, guestToken: token } = await service.create(
        { kind: 'guest', name: b.name, phone: b.phone },
        {
          typeKey: b.typeKey,
          title: b.title,
          text: b.text,
          attachments: b.attachments,
          subjectType: b.subjectType ?? null,
          subjectId: b.subjectId ?? null,
          organizationId: null,
        },
      );
      return reply.code(201).send({ ticket: ownTicketDto(ticket), accessToken: token });
    }),
  );

  app.get(
    `${BASE}/guest/:id`,
    handle(async (req, reply) => {
      const id = ticketId(req);
      const token = guestToken(req);
      if (id === null || token === null) return notFound(reply);
      const { ticket, events } = await service.viewOwn({ guestToken: token }, id);
      return reply.code(200).send({ ticket: ownTicketDto(ticket), events: events.map(eventDto) });
    }),
  );

  app.post(
    `${BASE}/guest/:id/messages`,
    handle(async (req, reply) => {
      const id = ticketId(req);
      const token = guestToken(req);
      if (id === null || token === null) return notFound(reply);
      const body = MessageBody.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const ticket = await service.requesterMessage({ guestToken: token }, id, body.data);
      return reply.code(201).send({ ticket: ownTicketDto(ticket) });
    }),
  );

  // ------------------------------------------------------------------ operator side

  const operator = deps.operator;
  if (!operator) return;
  const OPS = '/api/v1/platform/tickets';
  const guarded = { preHandler: [operator.preHandler] };
  const now = () => BigInt(clock.nowMs());

  app.get(
    `${OPS}/catalog`,
    guarded,
    handle(async (_req, reply) => reply.code(200).send(await service.catalog())),
  );

  app.get(
    OPS,
    guarded,
    handle(async (req, reply) => {
      const query = QueueQuery.safeParse(req.query);
      if (!query.success) return badRequest(reply, query.error);
      const q = query.data;
      const rows = await service.queue({
        ...(q.status !== undefined ? { statusKey: q.status } : {}),
        ...(q.category !== undefined ? { statusCategory: q.category } : {}),
        ...(q.type !== undefined ? { typeKey: q.type } : {}),
        ...(q.requesterKind !== undefined ? { requesterKind: q.requesterKind } : {}),
        ...(q.assignee !== undefined
          ? { assignee: q.assignee === 'me' ? operator.of(req).id : q.assignee }
          : {}),
        ...(q.organizationId !== undefined ? { organizationId: q.organizationId } : {}),
        ...(q.search !== undefined ? { search: q.search } : {}),
        ...(q.overdue === 'true' ? { overdueAtMs: clock.nowMs() } : {}),
        ...(q.before !== undefined ? { beforeMs: unixMsFromBigInt(BigInt(q.before)) } : {}),
        limit: q.limit,
      });
      const at = now();
      return reply.code(200).send({
        tickets: rows.map((t) => operatorTicketDto(t, at)),
        nextBefore:
          rows.length === q.limit ? Number(rows[rows.length - 1]?.lastActivityAtMs) : null,
      });
    }),
  );

  app.get(
    `${OPS}/:id`,
    guarded,
    handle(async (req, reply) => {
      const id = ticketId(req);
      if (id === null) return notFound(reply);
      const { ticket, events } = await service.viewAsOperator(id);
      return reply
        .code(200)
        .send({ ticket: operatorTicketDto(ticket, now()), events: events.map(eventDto) });
    }),
  );

  app.post(
    `${OPS}/:id/reply`,
    guarded,
    handle(async (req, reply) => {
      const id = ticketId(req);
      if (id === null) return notFound(reply);
      const body = ReplyBody.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const { statusKey, ...rest } = body.data;
      const ticket = await service.operatorReply(operator.of(req), id, {
        ...rest,
        ...(statusKey !== undefined ? { statusKey } : {}),
      });
      return reply.code(201).send({ ticket: operatorTicketDto(ticket, now()) });
    }),
  );

  app.post(
    `${OPS}/:id/status`,
    guarded,
    handle(async (req, reply) => {
      const id = ticketId(req);
      if (id === null) return notFound(reply);
      const body = StatusBody.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const ticket = await service.setStatus(operator.of(req), id, {
        statusKey: body.data.statusKey,
        note: body.data.note ?? null,
      });
      return reply.code(200).send({ ticket: operatorTicketDto(ticket, now()) });
    }),
  );

  app.post(
    `${OPS}/:id/assign`,
    guarded,
    handle(async (req, reply) => {
      const id = ticketId(req);
      if (id === null) return notFound(reply);
      const body = AssignBody.safeParse(req.body);
      if (!body.success) return badRequest(reply, body.error);
      const me = operator.of(req);
      const { assignee } = body.data;
      let target: TicketOperator | null = null;
      if (assignee === 'me') target = me;
      else if (assignee !== 'none') {
        target = await operator.findStaff(assignee);
        if (!target) {
          return reply.code(400).send({ error: 'Ticket Error', code: 'ASSIGNEE_UNKNOWN' });
        }
      }
      const ticket = await service.assign(me, id, target);
      return reply.code(200).send({ ticket: operatorTicketDto(ticket, now()) });
    }),
  );
}
