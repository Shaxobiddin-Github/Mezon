import {
  API_V1_PREFIX,
  DriverApplicationStatusSchema,
  DriverApproveRequestSchema,
  DriverDecisionRequestSchema,
  DriverDocumentReviewRequestSchema,
  DriverReviewDetailResponseSchema,
  DriverReviewListResponseSchema,
} from '@mezon/contracts';
import type {
  DriverActor,
  DriverApplicationBundle,
  DriverReviewStore,
  PlatformAuditOutcome,
  PlatformStore,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { PlatformJwtService } from '../platform/platform-jwt.js';
import { normalizeIp } from '../platform/platform-routes.js';
import type { SettingsService } from '../settings/settings-service.js';
import { type DocumentBox, documentSlot } from './document-box.js';
import { type DriverReason, loadDriverRules } from './driver-settings.js';
import {
  evaluateApplication,
  toApplicationDto,
  toDocumentDto,
  toEventDto,
  todayFor,
} from './rules.js';

const BASE = `${API_V1_PREFIX}/platform/drivers`;

export type DriverReviewEvent = {
  readonly name: 'driver.application_decided';
  readonly accountId: string;
  readonly regionId: string | null;
  readonly decision: 'approved' | 'rejected' | 'blocked' | 'unblocked';
};

export interface DriverReviewRoutesOptions {
  readonly store: DriverReviewStore;
  /** Sessions, staff accounts and the audit journal of the platform panel (read and append). */
  readonly platformStore: PlatformStore;
  readonly platformJwt: PlatformJwtService;
  /** Empty = any address; otherwise only these may use the panel. */
  readonly platformAllowedIps: readonly string[];
  readonly settings: SettingsService;
  readonly documentBox: DocumentBox | null;
  readonly idGen: { nextId(): UuidV7 };
  readonly clock: { nowMs(): UnixMs };
  /** Told about things worth counting; must not throw. */
  readonly onEvent?: (event: DriverReviewEvent) => void;
}

/**
 * Staff roles of the platform panel: a viewer only reads, support does everyday work (reviewing
 * documents, approving, returning, blocking), a superadmin does everything. Until the roles
 * migration is on main an admin row carries no role and every admin is a superadmin, which is
 * what the panel itself assumes; an unknown role value counts as the weakest one.
 */
export function driverReviewAllowed(role: unknown, method: string): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  return role === undefined || role === 'superadmin' || role === 'support';
}

interface Staff {
  readonly id: UuidV7;
  readonly login: string;
  readonly name: string;
}

const ListQuerySchema = z.strictObject({
  status: DriverApplicationStatusSchema.exclude(['draft']).optional(),
  regionId: z.string().uuid().optional(),
  q: z.string().trim().min(1).max(100).optional(),
  beforeMs: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * Phase 1 driver approval, the platform staff side (platform panel token):
 * - GET  /api/v1/platform/drivers/applications                 queue, filter by status, region, text
 * - GET  /api/v1/platform/drivers/applications/:id             one application with documents
 * - GET  /api/v1/platform/drivers/documents/:id/file           the file itself (every view is audited)
 * - POST /api/v1/platform/drivers/documents/:id/review         accept or reject one document
 * - POST /api/v1/platform/drivers/applications/:id/approve
 * - POST /api/v1/platform/drivers/applications/:id/reject      reason code from the settings list
 * - POST /api/v1/platform/drivers/applications/:id/block       reason code from the settings list
 * - POST /api/v1/platform/drivers/applications/:id/unblock
 * Every decision is written to the application's history and to the platform audit journal.
 */
export function registerDriverReviewRoutes(
  app: FastifyInstance,
  o: DriverReviewRoutesOptions,
): void {
  const { store, platformStore, settings, clock, idGen } = o;

  const fail = (
    reply: FastifyReply,
    status: number,
    code: string,
    message: string,
    details?: unknown,
  ) =>
    reply.code(status).send({
      error: status === 400 ? 'Validation Error' : 'Driver Error',
      code,
      message,
      ...(details === undefined ? {} : { details }),
    });
  const notFound = (reply: FastifyReply) => fail(reply, 404, 'NOT_FOUND', 'Not found');

  /**
   * The platform panel's own check, repeated here because these routes live outside the panel
   * module: allowed address, platform token, a live session and an active staff account, looked
   * up on every request.
   */
  const authenticate = async (req: FastifyRequest, reply: FastifyReply): Promise<Staff | null> => {
    const allowed = o.platformAllowedIps;
    if (allowed.length > 0 && !allowed.map(normalizeIp).includes(normalizeIp(req.ip))) {
      void reply.code(403).send({ error: 'Forbidden', code: 'PLATFORM_IP_DENIED' });
      return null;
    }
    const unauthorized = (message: string) => {
      void reply.code(401).send({ error: 'Unauthorized', message });
      return null;
    };
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return unauthorized('Missing Bearer token');
    let payload;
    try {
      payload = await o.platformJwt.verifyAccessToken(header.slice(7).trim());
    } catch {
      return unauthorized('Invalid or expired token');
    }
    const [session, admin] = await Promise.all([
      platformStore.getSession(payload.sid),
      platformStore.getAdminById(payload.sub),
    ]);
    if (
      !session ||
      session.adminId !== payload.sub ||
      session.revokedAtMs !== null ||
      session.expiresAtMs <= BigInt(clock.nowMs()) ||
      !admin ||
      admin.status !== 'active'
    ) {
      return unauthorized('Session is not active');
    }
    const staff = { id: admin.id, login: admin.login, name: admin.displayName };
    const role = (admin as { readonly role?: unknown }).role;
    if (!driverReviewAllowed(role, req.method)) {
      await platformStore.appendAudit({
        adminId: staff.id,
        adminLogin: staff.login,
        action: 'auth.role_denied',
        outcome: 'denied',
        ip: normalizeIp(req.ip),
        userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
        details: {
          route: `${req.method} ${req.routeOptions.url ?? ''}`,
          role: typeof role === 'string' ? role : null,
        },
        nowMs: clock.nowMs(),
      });
      void reply.code(403).send({ error: 'Forbidden', code: 'ROLE_FORBIDDEN' });
      return null;
    }
    return staff;
  };

  const withStaff =
    (fn: (staff: Staff, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      const staff = await authenticate(req, reply);
      if (!staff) return reply;
      return fn(staff, req, reply);
    };

  const audit = (
    req: FastifyRequest,
    staff: Staff,
    action: string,
    outcome: PlatformAuditOutcome,
    target: { readonly type: string; readonly id: string },
    details: Readonly<Record<string, string | number | boolean | null>> = {},
  ) => {
    const ua = req.headers['user-agent'];
    return platformStore.appendAudit({
      adminId: staff.id,
      adminLogin: staff.login,
      action,
      outcome,
      targetType: target.type,
      targetId: target.id,
      ip: normalizeIp(req.ip),
      userAgent: typeof ua === 'string' ? ua : '',
      details,
      nowMs: clock.nowMs(),
    });
  };

  const actorOf = (staff: Staff): DriverActor => ({
    kind: 'staff',
    id: `platform_admin:${staff.id}`,
    name: staff.name,
  });

  const idOf = (raw: string): UuidV7 | null => {
    try {
      return parseUuidV7(raw);
    } catch {
      return null;
    }
  };

  const detail = async (bundle: DriverApplicationBundle) => {
    const rules = await loadDriverRules(settings, { regionId: bundle.application.regionId });
    const today = todayFor(rules, clock.nowMs());
    const evaluation = evaluateApplication({
      application: bundle.application,
      documents: bundle.documents,
      rules,
      today,
    });
    const a = bundle.application;
    return {
      rules,
      evaluation,
      body: DriverReviewDetailResponseSchema.parse({
        application: {
          ...toApplicationDto(a),
          accountId: a.accountId,
          phone: a.phone,
          decidedBy: a.decidedBy,
        },
        documents: bundle.documents.map((d) => ({
          ...toDocumentDto(d, today),
          reviewedBy: d.reviewedBy,
        })),
        problems: evaluation.problems,
        mayWork: evaluation.mayWork,
        history: bundle.events.map((e) => ({ ...toEventDto(e), actorName: e.actorName })),
        rejectReasons: rules.rejectReasons,
        blockReasons: rules.blockReasons,
      }),
    };
  };

  /** A reason must come from the settings list; "other" must be explained in words. */
  const checkReason = (
    reply: FastifyReply,
    reasons: readonly DriverReason[],
    code: string,
    text: string | undefined,
  ): boolean => {
    if (!reasons.some((r) => r.code === code)) {
      void fail(reply, 400, 'UNKNOWN_REASON', 'Unknown reason code', {
        field: 'reasonCode',
        allowed: reasons.map((r) => r.code),
      });
      return false;
    }
    if (code === 'other' && !text) {
      void fail(reply, 400, 'REASON_TEXT_REQUIRED', 'Explain the reason in words', {
        field: 'reasonText',
      });
      return false;
    }
    return true;
  };

  app.get(
    `${BASE}/applications`,
    withStaff(async (_staff, req, reply) => {
      const parsed = ListQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return fail(reply, 400, 'VALIDATION_ERROR', 'Validation Error', parsed.error.flatten());
      }
      const limit = parsed.data.limit ?? 50;
      const rows = await store.list({
        status: parsed.data.status ?? null,
        regionId: parsed.data.regionId ?? null,
        search: parsed.data.q ?? null,
        beforeMs: parsed.data.beforeMs ?? null,
        limit,
      });
      const last = rows[rows.length - 1];
      return reply.send(
        DriverReviewListResponseSchema.parse({
          applications: rows.map((r) => ({
            id: r.id,
            accountId: r.accountId,
            phone: r.phone,
            status: r.status,
            transport: r.transport,
            regionId: r.regionId,
            fullName: r.fullName,
            submittedAtMs: r.submittedAtMs,
            decidedAtMs: r.decidedAtMs,
            pendingDocuments: r.pendingDocuments,
            updatedAtMs: r.updatedAtMs,
          })),
          nextBeforeMs: last && rows.length === limit ? last.updatedAtMs : null,
        }),
      );
    }),
  );

  app.get<{ Params: { id: string } }>(
    `${BASE}/applications/:id`,
    withStaff(async (staff, req, reply) => {
      const id = idOf((req.params as { id: string }).id);
      const bundle = id ? await store.getBundle(id) : null;
      if (!id || !bundle) return notFound(reply);
      // Opening an application shows personal data, so it leaves a trace like opening a file.
      await audit(req, staff, 'driver.application_view', 'ok', { type: 'driver_application', id });
      return reply.send((await detail(bundle)).body);
    }),
  );

  app.get<{ Params: { id: string } }>(
    `${BASE}/documents/:id/file`,
    withStaff(async (staff, req, reply) => {
      const id = idOf((req.params as { id: string }).id);
      const doc = id ? await store.getDocument(id) : null;
      if (!id || !doc) return notFound(reply);
      const target = { type: 'driver_document', id };
      const sealed = await store.getDocumentFile(id);
      const content =
        sealed && o.documentBox
          ? o.documentBox.open(sealed, documentSlot(doc.accountId, doc.id))
          : null;
      if (!content) {
        await audit(req, staff, 'driver.document_view', 'error', target, { kind: doc.kind });
        return fail(reply, 503, 'DOCUMENT_UNREADABLE', 'The file cannot be opened with this key');
      }
      await audit(req, staff, 'driver.document_view', 'ok', target, { kind: doc.kind });
      return reply
        .header('content-type', doc.contentType)
        .header('content-disposition', 'inline')
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .send(content);
    }),
  );

  app.post<{ Params: { id: string } }>(
    `${BASE}/documents/:id/review`,
    withStaff(async (staff, req, reply) => {
      const id = idOf((req.params as { id: string }).id);
      if (!id) return notFound(reply);
      const parsed = DriverDocumentReviewRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return fail(reply, 400, 'VALIDATION_ERROR', 'Validation Error', parsed.error.flatten());
      }
      const accept = parsed.data.decision === 'accept';
      const doc = await store.reviewDocument({
        documentId: id,
        eventId: idGen.nextId(),
        accept,
        reason: parsed.data.decision === 'reject' ? parsed.data.reason : null,
        actor: actorOf(staff),
        nowMs: clock.nowMs(),
      });
      if (!doc) return notFound(reply);
      await audit(
        req,
        staff,
        accept ? 'driver.document_accept' : 'driver.document_reject',
        'ok',
        { type: 'driver_document', id },
        { kind: doc.kind },
      );
      const bundle = await store.getBundle(parseUuidV7(doc.applicationId));
      return bundle ? reply.send((await detail(bundle)).body) : notFound(reply);
    }),
  );

  app.post<{ Params: { id: string } }>(
    `${BASE}/applications/:id/approve`,
    withStaff(async (staff, req, reply) => {
      const id = idOf((req.params as { id: string }).id);
      const parsed = DriverApproveRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return fail(reply, 400, 'VALIDATION_ERROR', 'Validation Error', parsed.error.flatten());
      }
      const bundle = id ? await store.getBundle(id) : null;
      if (!id || !bundle) return notFound(reply);
      const target = { type: 'driver_application', id };
      const { rules, evaluation } = await detail(bundle);
      const refuse = async (code: string, message: string, details: Record<string, unknown>) => {
        await audit(req, staff, 'driver.approve', 'denied', target, { reason: code });
        return fail(reply, 409, code, message, details);
      };
      if (bundle.application.status !== 'submitted') {
        return refuse('WRONG_STATUS', 'Only a submitted application can be approved', {
          status: bundle.application.status,
        });
      }
      if (evaluation.problems.length > 0) {
        return refuse('APPLICATION_INCOMPLETE', 'The application does not meet the rules', {
          problems: evaluation.problems,
        });
      }
      if (rules.requireDocumentsAccepted) {
        const required = new Set(rules.requiredDocuments[bundle.application.transport]);
        const pending = bundle.documents
          .filter((d) => required.has(d.kind) && d.status !== 'accepted')
          .map((d) => d.kind);
        if (pending.length > 0) {
          return refuse('DOCUMENTS_NOT_REVIEWED', 'Accept every required document first', {
            documents: pending,
          });
        }
      }
      if (rules.uniquePinfl && bundle.application.pinfl !== null) {
        const holder = await store.findPinflHolder(
          bundle.application.pinfl,
          bundle.application.accountId,
        );
        if (holder) {
          return refuse('DUPLICATE_PERSON', 'Another driver is registered with this JShShIR', {
            applicationId: holder,
          });
        }
      }
      const result = await store.decide({
        applicationId: id,
        eventId: idGen.nextId(),
        action: 'approved',
        from: ['submitted'],
        to: 'approved',
        reasonCode: null,
        reasonText: parsed.data.note || null,
        actor: actorOf(staff),
        membership: { idIfNew: idGen.nextId(), status: 'active' },
        nowMs: clock.nowMs(),
      });
      if (!result.ok) {
        return refuse('WRONG_STATUS', 'The application changed meanwhile', {});
      }
      await audit(req, staff, 'driver.approve', 'ok', target);
      o.onEvent?.({
        name: 'driver.application_decided',
        accountId: result.application.accountId,
        regionId: result.application.regionId,
        decision: 'approved',
      });
      const after = await store.getBundle(id);
      return after ? reply.send((await detail(after)).body) : notFound(reply);
    }),
  );

  /** reject, block and unblock differ only in the statuses, the reason list and the role change. */
  const decision = (
    path: 'reject' | 'block' | 'unblock',
    spec: {
      readonly from: 'submitted' | 'approved' | 'blocked';
      readonly to: 'rejected' | 'blocked' | 'approved';
      readonly decision: DriverReviewEvent['decision'];
      readonly membership: 'active' | 'blocked' | null;
    },
  ) => {
    app.post<{ Params: { id: string } }>(
      `${BASE}/applications/:id/${path}`,
      withStaff(async (staff, req, reply) => {
        const id = idOf((req.params as { id: string }).id);
        const bundle = id ? await store.getBundle(id) : null;
        if (!id || !bundle) return notFound(reply);
        let reasonCode: string | null = null;
        let reasonText: string | null = null;
        if (path === 'unblock') {
          const parsed = DriverApproveRequestSchema.safeParse(req.body ?? {});
          if (!parsed.success) {
            return fail(reply, 400, 'VALIDATION_ERROR', 'Validation Error', parsed.error.flatten());
          }
          reasonText = parsed.data.note || null;
        } else {
          const parsed = DriverDecisionRequestSchema.safeParse(req.body);
          if (!parsed.success) {
            return fail(reply, 400, 'VALIDATION_ERROR', 'Validation Error', parsed.error.flatten());
          }
          const rules = await loadDriverRules(settings, { regionId: bundle.application.regionId });
          const reasons = path === 'reject' ? rules.rejectReasons : rules.blockReasons;
          if (!checkReason(reply, reasons, parsed.data.reasonCode, parsed.data.reasonText)) {
            return reply;
          }
          reasonCode = parsed.data.reasonCode;
          reasonText = parsed.data.reasonText || null;
        }
        const target = { type: 'driver_application', id };
        const result = await store.decide({
          applicationId: id,
          eventId: idGen.nextId(),
          action: spec.decision,
          from: [spec.from],
          to: spec.to,
          reasonCode,
          reasonText,
          actor: actorOf(staff),
          membership: spec.membership ? { idIfNew: idGen.nextId(), status: spec.membership } : null,
          nowMs: clock.nowMs(),
        });
        if (!result.ok) {
          await audit(req, staff, `driver.${path}`, 'denied', target, { reason: 'WRONG_STATUS' });
          return fail(
            reply,
            409,
            'WRONG_STATUS',
            `Only a ${spec.from} application can be changed this way`,
            {
              status: bundle.application.status,
            },
          );
        }
        await audit(req, staff, `driver.${path}`, 'ok', target, { reasonCode });
        o.onEvent?.({
          name: 'driver.application_decided',
          accountId: result.application.accountId,
          regionId: result.application.regionId,
          decision: spec.decision,
        });
        const after = await store.getBundle(id);
        return after ? reply.send((await detail(after)).body) : notFound(reply);
      }),
    );
  };

  decision('reject', { from: 'submitted', to: 'rejected', decision: 'rejected', membership: null });
  decision('block', {
    from: 'approved',
    to: 'blocked',
    decision: 'blocked',
    membership: 'blocked',
  });
  decision('unblock', {
    from: 'blocked',
    to: 'approved',
    decision: 'unblocked',
    membership: 'active',
  });
}
