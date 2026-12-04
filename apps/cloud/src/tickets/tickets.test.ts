import {
  CloudSettingsStore,
  CloudTicketStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from '../config.js';
import type { LoginCodeMessage, LoginCodeSender } from '../identity/code-sender.js';
import { buildCloudServer } from '../server.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { registerTicketRoutes } from './ticket-routes.js';
import { TicketService } from './ticket-service.js';
import { TICKET_SETTINGS, loadTicketPolicy } from './ticket-settings.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

class RecordingSender implements LoginCodeSender {
  readonly channel = 'sms' as const;
  last = '';
  send(message: LoginCodeMessage): Promise<void> {
    this.last = message.code;
    return Promise.resolve();
  }
}

interface Json {
  [key: string]: unknown;
}

const MIN = 60;

describePg('@mezon/cloud - complaints and requests (specification 11.4)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let desk: FastifyInstance;
  let settings: SettingsService;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_795_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const advance = (sec: number) => {
    now += BigInt(sec) * 1000n;
  };
  let deviceSeq = 0;
  const actor = { id: 'test', name: 'Test' };
  const platform = { kind: 'platform' as const, id: null };

  const call = async (
    app: FastifyInstance,
    method: 'GET' | 'POST',
    url: string,
    payload?: Json,
    headers: Record<string, string> = {},
  ) => {
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: JSON.parse(res.payload) as Json };
  };
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  /** The operator side runs on a bare app whose guard trusts a header (the real one is the panel's). */
  const asOperator = (id: string) => ({ 'x-test-operator': id });

  const signIn = async (phone: string): Promise<string> => {
    const deviceId = `device-${String((deviceSeq += 1)).padStart(12, '0')}`;
    const asked = await call(server, 'POST', '/api/v1/account/login/code', { phone, deviceId });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const verified = await call(server, 'POST', '/api/v1/account/login/verify', {
      challengeId: asked.body.challengeId,
      code: sender.last,
      deviceId,
      platform: 'android',
    });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    return (verified.body.tokens as { accessToken: string }).accessToken;
  };

  const set = (key: string, value: unknown) =>
    settings.set({ key, scope: platform, value, actor, urgent: true, note: 'test' });

  const open = async (token: string, extra: Json = {}) => {
    const res = await call(
      server,
      'POST',
      '/api/v1/tickets',
      { typeKey: 'order', title: 'Buyurtma kelmadi', text: 'Bir soatdan beri kutyapman', ...extra },
      bearer(token),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.ticket as Json & { id: string; code: string };
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-tickets-app-password-12345678';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    server = await buildCloudServer({
      config: loadCloudConfig({
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: 'test-jwt-secret-that-is-long-enough-123456',
        NODE_ENV: 'test',
      }),
      conn: appConn,
      idGen,
      clock,
      loginCodeSender: sender,
      identityPolicy: { codeRequestsPerMinutePerIp: 1000, verifyRequestsPerMinutePerIp: 1000 },
      settingsCacheTtlMs: 0,
    });
    settings = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock,
      secretBox: null,
      cacheTtlMs: 0,
    });
    desk = Fastify();
    registerTicketRoutes(desk, {
      service: new TicketService({
        store: new CloudTicketStore(appConn.pool, () => idGen.nextId()),
        policy: () => loadTicketPolicy(settings),
        clock,
      }),
      clock,
      resolveAccount: () => Promise.resolve(null),
      operator: {
        preHandler: async (req, reply) => {
          if (typeof req.headers['x-test-operator'] !== 'string') {
            return reply.code(401).send({ error: 'Unauthorized' });
          }
        },
        of: (req) => {
          const id = String(req.headers['x-test-operator']);
          return { id, name: `Operator ${id}` };
        },
        findStaff: (id) =>
          Promise.resolve(id.startsWith('op-') ? { id, name: `Operator ${id}` } : null),
      },
    });
  }, 120_000);

  afterAll(async () => {
    await desk?.close();
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('is switched off until the setting says otherwise', async () => {
    const token = await signIn('901100001');
    const res = await call(
      server,
      'POST',
      '/api/v1/tickets',
      { typeKey: 'order', title: 'Savol bor', text: 'Salom' },
      bearer(token),
    );
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('TICKETS_OFF');
    expect((await call(server, 'GET', '/api/v1/tickets/catalog')).status).toBe(404);
    expect(
      (await call(desk, 'GET', '/api/v1/platform/tickets', undefined, asOperator('op-1'))).status,
    ).toBe(404);

    await set(TICKET_SETTINGS.enabled.key, true);
    const catalog = await call(server, 'GET', '/api/v1/tickets/catalog');
    expect(catalog.status).toBe(200);
    expect((catalog.body.types as Json[]).map((t) => t.key)).toContain('order');
    expect(catalog.body.guestEnabled).toBe(false);
  });

  it('opens a ticket, lets its owner follow it and hides it from everybody else', async () => {
    const owner = await signIn('901100002');
    const stranger = await signIn('901100003');
    expect(
      (await call(server, 'POST', '/api/v1/tickets', { typeKey: 'order', title: 'x', text: 'y' }))
        .status,
    ).toBe(401);

    const ticket = await open(owner, {
      subjectType: 'order',
      subjectId: 'A-1001',
      attachments: [{ ref: 's3://uploads/photo-1.jpg', name: 'photo-1.jpg', mime: 'image/jpeg' }],
    });
    expect(ticket.statusKey).toBe('new');
    expect(ticket.code).toMatch(/^[2-9A-Z]{8}$/);

    const mine = await call(server, 'GET', '/api/v1/tickets', undefined, bearer(owner));
    expect((mine.body.tickets as Json[]).map((t) => t.id)).toEqual([ticket.id]);

    const view = await call(
      server,
      'GET',
      `/api/v1/tickets/${ticket.id}`,
      undefined,
      bearer(owner),
    );
    expect(view.status).toBe(200);
    const events = view.body.events as Json[];
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe('created');
    expect(events[0]?.attachments).toEqual([
      { ref: 's3://uploads/photo-1.jpg', name: 'photo-1.jpg', mime: 'image/jpeg' },
    ]);

    const other = await call(
      server,
      'GET',
      `/api/v1/tickets/${ticket.id}`,
      undefined,
      bearer(stranger),
    );
    expect(other.status).toBe(404);
    const otherMsg = await call(
      server,
      'POST',
      `/api/v1/tickets/${ticket.id}/messages`,
      { text: 'meniki emas' },
      bearer(stranger),
    );
    expect(otherMsg.status).toBe(404);
    expect(
      (await call(server, 'GET', '/api/v1/tickets', undefined, bearer(stranger))).body.tickets,
    ).toEqual([]);
  });

  it('refuses an unknown type, a role the account does not hold and too many attachments', async () => {
    const token = await signIn('901100004');
    const post = (extra: Json) =>
      call(
        server,
        'POST',
        '/api/v1/tickets',
        { typeKey: 'order', title: 'Savol bor', text: 'Salom', ...extra },
        bearer(token),
      );
    expect((await post({ typeKey: 'nonexistent' })).body.code).toBe('TICKET_TYPE_UNKNOWN');
    const merchant = await post({ as: 'merchant' });
    expect(merchant.status).toBe(403);
    expect(merchant.body.code).toBe('REQUESTER_KIND_NOT_ALLOWED');
    const many = await post({
      attachments: Array.from({ length: 6 }, (_, i) => ({ ref: `file-${String(i)}` })),
    });
    expect(many.body.code).toBe('TOO_MANY_ATTACHMENTS');
  });

  it('runs the operator flow: queue, reply, internal note, status, assignment, journal', async () => {
    let owner = await signIn('901100005');
    const ticket = await open(owner);
    const ops = '/api/v1/platform/tickets';
    expect((await call(desk, 'GET', ops)).status).toBe(401);

    const queue = await call(
      desk,
      'GET',
      `${ops}?assignee=none&category=open`,
      undefined,
      asOperator('op-1'),
    );
    expect(queue.status).toBe(200);
    const queued = (queue.body.tickets as Json[]).find((t) => t.id === ticket.id);
    expect(queued).toBeDefined();
    expect((queued?.sla as Json).firstResponseBreached).toBe(false);
    expect((queued?.requester as Json).kind).toBe('customer');

    advance(10 * MIN);
    const note = await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/reply`,
      { text: "Do'kon bilan gaplashish kerak", internal: true },
      asOperator('op-1'),
    );
    expect(note.status).toBe(201);
    // A note is not an answer: nobody owns the ticket yet and the first-response timer still runs.
    expect((note.body.ticket as Json).assignee).toBeNull();
    expect(((note.body.ticket as Json).sla as Json).firstRespondedAtMs).toBeNull();

    const reply = await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/reply`,
      { text: 'Tekshiryapmiz, manzilni yozing', statusKey: 'waiting_requester' },
      asOperator('op-1'),
    );
    expect(reply.status).toBe(201);
    const replied = reply.body.ticket as Json;
    expect(replied.statusKey).toBe('waiting_requester');
    expect(replied.assignee).toEqual({ id: 'op-1', name: 'Operator op-1' });
    expect((replied.sla as Json).firstRespondedAtMs).toBe(Number(now));
    expect((replied.sla as Json).paused).toBe(true);

    // The requester sees the answer and the status change, but not the note or who owns it.
    const view = await call(
      server,
      'GET',
      `/api/v1/tickets/${ticket.id}`,
      undefined,
      bearer(owner),
    );
    const kinds = (view.body.events as Json[]).map((e) => e.kind);
    expect(kinds).toEqual(['created', 'message', 'status']);
    expect(JSON.stringify(view.body)).not.toContain('gaplashish');
    expect((view.body.ticket as Json).assignee).toBeUndefined();

    // Waiting for the requester does not eat into the resolve deadline.
    const dueBefore = (replied.sla as Json).resolveDueMs as number;
    advance(120 * MIN);
    // The access token is short-lived: after a long wait the app signs in again.
    owner = await signIn('901100005');
    const answer = await call(
      server,
      'POST',
      `/api/v1/tickets/${ticket.id}/messages`,
      { text: 'Chilonzor 5, 12-uy' },
      bearer(owner),
    );
    expect(answer.status).toBe(201);
    expect((answer.body.ticket as Json).statusKey).toBe('new');
    const afterAnswer = await call(
      desk,
      'GET',
      `${ops}/${ticket.id}`,
      undefined,
      asOperator('op-2'),
    );
    const sla = (afterAnswer.body.ticket as Json).sla as Json;
    expect(sla.paused).toBe(false);
    expect(sla.resolveDueMs).toBe(dueBefore + 120 * MIN * 1000);

    const handover = await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/assign`,
      { assignee: 'op-2' },
      asOperator('op-1'),
    );
    expect((handover.body.ticket as Json).assignee).toEqual({ id: 'op-2', name: 'Operator op-2' });
    const unknown = await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/assign`,
      { assignee: 'nobody' },
      asOperator('op-1'),
    );
    expect(unknown.body.code).toBe('ASSIGNEE_UNKNOWN');
    const mineQueue = await call(desk, 'GET', `${ops}?assignee=me`, undefined, asOperator('op-2'));
    expect((mineQueue.body.tickets as Json[]).map((t) => t.id)).toContain(ticket.id);

    const badStatus = await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/status`,
      { statusKey: 'made_up' },
      asOperator('op-2'),
    );
    expect(badStatus.body.code).toBe('TICKET_STATUS_UNKNOWN');
    const closed = await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/status`,
      { statusKey: 'resolved', note: 'Buyurtma yetkazildi' },
      asOperator('op-2'),
    );
    expect((closed.body.ticket as Json).statusCategory).toBe('closed');
    expect((closed.body.ticket as Json).resolvedAtMs).toBe(Number(now));

    const journal = await call(desk, 'GET', `${ops}/${ticket.id}`, undefined, asOperator('op-2'));
    const steps = (journal.body.events as Json[]).map(
      (e) => `${String(e.kind)}:${String(e.actorKind)}`,
    );
    expect(steps).toEqual([
      'created:requester',
      'note:operator',
      'message:operator',
      'assigned:operator',
      'status:operator',
      'message:requester',
      'status:system',
      'assigned:operator',
      'status:operator',
    ]);
  });

  it('marks missed deadlines and finds them with the overdue filter', async () => {
    await set(TICKET_SETTINGS.firstResponseMin.key, 15);
    const owner = await signIn('901100006');
    const ticket = await open(owner);
    const ops = '/api/v1/platform/tickets';
    const overdue = async () =>
      (
        (await call(desk, 'GET', `${ops}?overdue=true`, undefined, asOperator('op-1'))).body
          .tickets as Json[]
      ).map((t) => t.id);
    expect(await overdue()).not.toContain(ticket.id);
    advance(16 * MIN);
    expect(await overdue()).toContain(ticket.id);
    const view = await call(desk, 'GET', `${ops}/${ticket.id}`, undefined, asOperator('op-1'));
    expect(((view.body.ticket as Json).sla as Json).firstResponseBreached).toBe(true);
    // A late answer stops the list entry, but the breach stays on the record.
    await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/reply`,
      { text: 'Uzr, kechikdik' },
      asOperator('op-1'),
    );
    expect(await overdue()).not.toContain(ticket.id);
    const after = await call(desk, 'GET', `${ops}/${ticket.id}`, undefined, asOperator('op-1'));
    expect(((after.body.ticket as Json).sla as Json).firstResponseBreached).toBe(true);
  });

  it('reopens a closed ticket on a reply only inside the reopen window, and caps open tickets', async () => {
    let owner = await signIn('901100007');
    const ticket = await open(owner);
    const ops = '/api/v1/platform/tickets';
    await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/status`,
      { statusKey: 'resolved' },
      asOperator('op-1'),
    );
    advance(60 * MIN);
    // The access token is short-lived: after a long wait the app signs in again.
    owner = await signIn('901100007');
    const reopened = await call(
      server,
      'POST',
      `/api/v1/tickets/${ticket.id}/messages`,
      { text: 'Hali hal bo‘lmadi' },
      bearer(owner),
    );
    expect(reopened.status).toBe(201);
    expect((reopened.body.ticket as Json).statusCategory).toBe('open');

    await call(
      desk,
      'POST',
      `${ops}/${ticket.id}/status`,
      { statusKey: 'resolved' },
      asOperator('op-1'),
    );
    advance(73 * 60 * MIN);
    owner = await signIn('901100007');
    const late = await call(
      server,
      'POST',
      `/api/v1/tickets/${ticket.id}/messages`,
      { text: 'Yana savol' },
      bearer(owner),
    );
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('TICKET_CLOSED');

    await set(TICKET_SETTINGS.maxOpenPerRequester.key, 2);
    await open(owner);
    await open(owner);
    const third = await call(
      server,
      'POST',
      '/api/v1/tickets',
      { typeKey: 'other', title: 'Uchinchi', text: 'Salom' },
      bearer(owner),
    );
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('TOO_MANY_OPEN_TICKETS');
  });

  it('takes a guest ticket only when allowed, and follows it with the one-time secret', async () => {
    const body = {
      typeKey: 'other',
      title: 'Hamkorlik',
      text: "Do'konimni ulamoqchiman",
      name: 'Aziz',
      phone: '+998 90 110-00-08',
    };
    const refused = await call(server, 'POST', '/api/v1/tickets/guest', body);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('GUEST_TICKETS_OFF');

    await set(TICKET_SETTINGS.guestEnabled.key, true);
    const created = await call(server, 'POST', '/api/v1/tickets/guest', body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = (created.body.ticket as Json).id as string;
    const token = created.body.accessToken as string;
    expect(token.length).toBeGreaterThanOrEqual(32);

    const url = `/api/v1/tickets/guest/${id}`;
    expect((await call(server, 'GET', url)).status).toBe(404);
    expect(
      (await call(server, 'GET', url, undefined, { 'x-ticket-token': 'x'.repeat(32) })).status,
    ).toBe(404);
    const view = await call(server, 'GET', url, undefined, { 'x-ticket-token': token });
    expect(view.status).toBe(200);
    const more = await call(
      server,
      'POST',
      `${url}/messages`,
      { text: 'Telefon qiling' },
      { 'x-ticket-token': token },
    );
    expect(more.status).toBe(201);

    const found = await call(
      desk,
      'GET',
      '/api/v1/platform/tickets?search=%2B998901100008',
      undefined,
      asOperator('op-1'),
    );
    const row = (found.body.tickets as Json[])[0];
    expect(row?.id).toBe(id);
    expect((row?.requester as Json).kind).toBe('guest');
    // The secret is stored hashed and never comes back.
    expect(JSON.stringify(found.body)).not.toContain(token);
  });

  it('follows types and statuses from the settings', async () => {
    await set(TICKET_SETTINGS.types.key, [
      { key: 'order', titleUz: 'Buyurtma', titleRu: 'Заказ' },
      {
        key: 'payout',
        titleUz: "To'lov olish",
        titleRu: 'Выплата',
        requesterKinds: ['merchant', 'courier'],
        resolveMin: 60,
      },
      { key: 'legacy', titleUz: 'Eski', titleRu: 'Старое', active: false },
    ]);
    await set(TICKET_SETTINGS.statuses.key, [
      { key: 'new', titleUz: 'Yangi', titleRu: 'Новое', category: 'open' },
      { key: 'escalated', titleUz: 'Rahbarga uzatildi', titleRu: 'Эскалация', category: 'open' },
      { key: 'resolved', titleUz: 'Hal qilindi', titleRu: 'Решено', category: 'closed' },
    ]);
    const token = await signIn('901100009');
    const catalog = await call(server, 'GET', '/api/v1/tickets/catalog');
    expect((catalog.body.types as Json[]).map((t) => t.key)).toEqual(['order', 'payout']);

    const post = (typeKey: string) =>
      call(
        server,
        'POST',
        '/api/v1/tickets',
        { typeKey, title: 'Savol bor', text: 'Salom' },
        bearer(token),
      );
    expect((await post('legacy')).body.code).toBe('TICKET_TYPE_UNKNOWN');
    expect((await post('payout')).body.code).toBe('TICKET_TYPE_NOT_ALLOWED');
    const ticket = (await post('order')).body.ticket as Json;
    const moved = await call(
      desk,
      'POST',
      `/api/v1/platform/tickets/${String(ticket.id)}/status`,
      { statusKey: 'escalated' },
      asOperator('op-1'),
    );
    expect((moved.body.ticket as Json).statusKey).toBe('escalated');
    const gone = await call(
      desk,
      'POST',
      `/api/v1/platform/tickets/${String(ticket.id)}/status`,
      { statusKey: 'waiting_requester' },
      asOperator('op-1'),
    );
    expect(gone.body.code).toBe('TICKET_STATUS_UNKNOWN');
  });

  it('keeps the journal append-only for the runtime database role', async () => {
    await expect(
      appConn.pool.query('UPDATE support_ticket_events SET body = $1', ['x']),
    ).rejects.toThrow(/permission denied/);
    await expect(appConn.pool.query('DELETE FROM support_ticket_events')).rejects.toThrow(
      /permission denied/,
    );
  });
});
