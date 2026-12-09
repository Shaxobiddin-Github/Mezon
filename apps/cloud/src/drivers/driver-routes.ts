import { createHash } from 'node:crypto';
import {
  API_V1_PREFIX,
  DriverApplicationResponseSchema,
  type DriverRegistrationRulesDto,
  DriverRegistrationRulesDtoSchema,
  SaveDriverApplicationRequestSchema,
  UploadDriverDocumentRequestSchema,
} from '@mezon/contracts';
import type { CloudDriverStore, DriverApplicationBundle } from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { type AuthenticatedAccount, IdentityError } from '../identity/identity-service.js';
import type { SettingsService } from '../settings/settings-service.js';
import { type DocumentBox, documentSlot, sniffContentType } from './document-box.js';
import { type DriverRules, loadDriverRules } from './driver-settings.js';
import {
  evaluateApplication,
  toApplicationDto,
  toDocumentDto,
  toEventDto,
  todayFor,
} from './rules.js';

const BASE = `${API_V1_PREFIX}/driver`;

/**
 * Hard ceiling of an upload request. The real limit is the `drivers.documents.max_file_bytes`
 * setting (at most 8 MB); base64 adds a third on top of it.
 */
const UPLOAD_BODY_LIMIT = 12 * 1024 * 1024;

export type DriverEvent =
  | {
      readonly name: 'driver.application_submitted';
      readonly accountId: string;
      readonly regionId: string | null;
      readonly transport: string;
    }
  | {
      readonly name: 'driver.document_uploaded';
      readonly accountId: string;
      readonly kind: string;
    };

export interface DriverRoutesOptions {
  readonly store: CloudDriverStore;
  readonly settings: SettingsService;
  /** Checks an account access token; throws `IdentityError` when it is not valid. */
  readonly authenticate: (accessToken: string) => Promise<AuthenticatedAccount>;
  /** Null when the server has no key for document files: uploads are refused. */
  readonly documentBox: DocumentBox | null;
  readonly idGen: { nextId(): UuidV7 };
  readonly clock: { nowMs(): UnixMs };
  /** Told about things worth counting; must not throw. */
  readonly onEvent?: (event: DriverEvent) => void;
}

const publicRules = (rules: DriverRules): DriverRegistrationRulesDto =>
  DriverRegistrationRulesDtoSchema.parse({
    enabled: rules.enabled,
    transports: rules.transports,
    documentKinds: rules.documentKinds,
    requiredDocuments: rules.requiredDocuments,
    requiredFields: rules.requiredFields,
    minAgeYears: rules.minAgeYears,
    maxFileBytes: rules.maxFileBytes,
    allowedContentTypes: rules.allowedContentTypes,
  });

/**
 * Phase 1 driver registration, the driver's own side (unified account token):
 * - GET  /api/v1/driver/registration/rules        what is required, for a region
 * - GET  /api/v1/driver/application               the application, its documents and what is missing
 * - PUT  /api/v1/driver/application               save the form (while it is a draft or was returned)
 * - POST /api/v1/driver/application/documents     upload one document file
 * - POST /api/v1/driver/application/submit        send it to platform staff
 * Approval, rejection and blocking are done by platform staff (`driver-review-routes.ts`).
 */
export function registerDriverRoutes(app: FastifyInstance, o: DriverRoutesOptions): void {
  const { store, settings, clock, idGen } = o;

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

  /** Runs a handler for a signed-in account; an identity failure becomes its HTTP answer. */
  const withAccount =
    (
      fn: (
        auth: AuthenticatedAccount,
        req: FastifyRequest,
        reply: FastifyReply,
      ) => Promise<unknown>,
    ) =>
    async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      try {
        const header = req.headers.authorization;
        if (!header?.startsWith('Bearer ')) {
          throw new IdentityError('UNAUTHORIZED', 401, 'Authentication required');
        }
        const auth = await o.authenticate(header.slice(7).trim());
        return await fn(auth, req, reply);
      } catch (err) {
        if (err instanceof IdentityError) {
          return reply.code(err.statusCode).send({
            error: err.statusCode === 401 ? 'Unauthorized' : 'Identity Error',
            code: err.code,
            message: err.message,
          });
        }
        throw err;
      }
    };

  const respond = (bundle: DriverApplicationBundle | null, rules: DriverRules) => {
    if (!bundle) {
      return DriverApplicationResponseSchema.parse({
        application: null,
        documents: [],
        problems: [],
        mayWork: false,
        history: [],
      });
    }
    const today = todayFor(rules, clock.nowMs());
    const evaluation = evaluateApplication({
      application: bundle.application,
      documents: bundle.documents,
      rules,
      today,
    });
    return DriverApplicationResponseSchema.parse({
      application: toApplicationDto(bundle.application),
      documents: bundle.documents.map((d) => toDocumentDto(d, today)),
      problems: evaluation.problems,
      mayWork: evaluation.mayWork,
      history: bundle.events.map(toEventDto),
    });
  };

  const registrationOff = (reply: FastifyReply) =>
    fail(reply, 403, 'DRIVER_REGISTRATION_OFF', 'Driver registration is not open here');

  app.get<{ Querystring: { regionId?: string } }>(
    `${BASE}/registration/rules`,
    withAccount(async (_auth, req, reply) => {
      const raw = (req.query as { regionId?: string }).regionId;
      let regionId: string | null = null;
      if (raw !== undefined && raw !== '') {
        try {
          regionId = parseUuidV7(raw);
        } catch {
          return fail(reply, 400, 'VALIDATION_ERROR', 'Bad regionId');
        }
      }
      return reply.send(publicRules(await loadDriverRules(settings, { regionId })));
    }),
  );

  app.get(
    `${BASE}/application`,
    withAccount(async (auth, _req, reply) => {
      const bundle = await store.getBundle(auth.account.id);
      const rules = await loadDriverRules(settings, {
        regionId: bundle?.application.regionId ?? null,
      });
      return reply.send(respond(bundle, rules));
    }),
  );

  app.put(
    `${BASE}/application`,
    withAccount(async (auth, req, reply) => {
      const parsed = SaveDriverApplicationRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return fail(reply, 400, 'VALIDATION_ERROR', 'Validation Error', parsed.error.flatten());
      }
      const body = parsed.data;
      if (body.regionId !== null && !(await store.regionExists(body.regionId))) {
        return fail(reply, 400, 'VALIDATION_ERROR', 'Unknown region', { field: 'regionId' });
      }
      const rules = await loadDriverRules(settings, { regionId: body.regionId });
      if (!rules.enabled) return registrationOff(reply);
      if (!rules.transports.includes(body.transport)) {
        return fail(reply, 400, 'TRANSPORT_NOT_OPEN', 'This transport is not accepted here', {
          field: 'transport',
        });
      }
      const saved = await store.saveApplication({
        idIfNew: idGen.nextId(),
        accountId: auth.account.id,
        phone: auth.account.phone,
        transport: body.transport,
        regionId: body.regionId,
        fullName: body.fullName,
        birthDate: body.birthDate,
        pinfl: body.pinfl,
        detailsJson: JSON.stringify(body.details),
        nowMs: clock.nowMs(),
      });
      if (!saved) {
        return fail(reply, 409, 'APPLICATION_LOCKED', 'The application cannot be changed now');
      }
      return reply.send(respond(await store.getBundle(auth.account.id), rules));
    }),
  );

  app.post(
    `${BASE}/application/documents`,
    { bodyLimit: UPLOAD_BODY_LIMIT },
    withAccount(async (auth, req, reply) => {
      const parsed = UploadDriverDocumentRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return fail(reply, 400, 'VALIDATION_ERROR', 'Validation Error', parsed.error.flatten());
      }
      const body = parsed.data;
      const bundle = await store.getBundle(auth.account.id);
      if (!bundle) {
        return fail(reply, 409, 'APPLICATION_MISSING', 'Save the application form first');
      }
      const { application } = bundle;
      const rules = await loadDriverRules(settings, { regionId: application.regionId });
      // An approved driver renews an expiring document even where new applications are closed.
      if (!rules.enabled && application.status !== 'approved') return registrationOff(reply);
      if (application.status === 'submitted' || application.status === 'blocked') {
        return fail(reply, 409, 'APPLICATION_LOCKED', 'Documents cannot be changed now');
      }
      const kind = rules.documentKinds.find((k) => k.key === body.kind);
      if (!kind) {
        return fail(reply, 400, 'UNKNOWN_DOCUMENT_KIND', 'Unknown document kind', {
          field: 'kind',
        });
      }
      if (!o.documentBox) {
        return fail(reply, 503, 'DOCUMENT_STORAGE_OFF', 'Document storage is not configured');
      }
      if (!rules.allowedContentTypes.includes(body.contentType)) {
        return fail(reply, 400, 'FILE_TYPE_NOT_ALLOWED', 'This file type is not accepted', {
          allowed: rules.allowedContentTypes,
        });
      }
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body.dataBase64)) {
        return fail(reply, 400, 'VALIDATION_ERROR', 'dataBase64 is not base64', {
          field: 'dataBase64',
        });
      }
      const content = Buffer.from(body.dataBase64, 'base64');
      if (content.length === 0 || content.length > rules.maxFileBytes) {
        return fail(reply, 413, 'FILE_TOO_LARGE', 'The file is too large', {
          maxFileBytes: rules.maxFileBytes,
        });
      }
      if (sniffContentType(content) !== body.contentType) {
        return fail(reply, 400, 'FILE_CONTENT_MISMATCH', 'The file is not what its type says');
      }
      const today = todayFor(rules, clock.nowMs());
      const expiresOn = body.expiresOn ?? null;
      if (kind.expires && expiresOn === null) {
        return fail(reply, 400, 'DOCUMENT_EXPIRY_MISSING', 'This document needs an expiry date', {
          field: 'expiresOn',
        });
      }
      if (expiresOn !== null && expiresOn < today) {
        return fail(reply, 400, 'DOCUMENT_EXPIRED', 'This document has already expired', {
          field: 'expiresOn',
        });
      }
      const documentId = idGen.nextId();
      await store.addDocument({
        id: documentId,
        eventId: idGen.nextId(),
        applicationId: application.id,
        accountId: auth.account.id,
        kind: kind.key,
        documentNumber: body.documentNumber ?? null,
        issuedOn: body.issuedOn ?? null,
        expiresOn,
        contentType: body.contentType,
        sizeBytes: content.length,
        sha256: createHash('sha256').update(content).digest('hex'),
        contentSealed: o.documentBox.seal(content, documentSlot(auth.account.id, documentId)),
        actorName: application.fullName,
        nowMs: clock.nowMs(),
      });
      o.onEvent?.({ name: 'driver.document_uploaded', accountId: auth.account.id, kind: kind.key });
      return reply.code(201).send(respond(await store.getBundle(auth.account.id), rules));
    }),
  );

  app.post(
    `${BASE}/application/submit`,
    withAccount(async (auth, _req, reply) => {
      const bundle = await store.getBundle(auth.account.id);
      if (!bundle) {
        return fail(reply, 409, 'APPLICATION_MISSING', 'Save the application form first');
      }
      const { application } = bundle;
      const rules = await loadDriverRules(settings, { regionId: application.regionId });
      if (!rules.enabled) return registrationOff(reply);
      if (application.status !== 'draft' && application.status !== 'rejected') {
        return fail(reply, 409, 'APPLICATION_LOCKED', 'The application was already sent');
      }
      if (application.submitCount >= rules.maxSubmits) {
        return fail(reply, 409, 'SUBMIT_LIMIT_REACHED', 'The application was sent too many times', {
          maxSubmits: rules.maxSubmits,
        });
      }
      const { problems } = evaluateApplication({
        application,
        documents: bundle.documents,
        rules,
        today: todayFor(rules, clock.nowMs()),
      });
      if (problems.length > 0) {
        return fail(reply, 422, 'APPLICATION_INCOMPLETE', 'The application is not complete', {
          problems,
        });
      }
      const sent = await store.submit({
        accountId: auth.account.id,
        eventId: idGen.nextId(),
        actorName: application.fullName,
        nowMs: clock.nowMs(),
      });
      if (!sent) {
        return fail(reply, 409, 'APPLICATION_LOCKED', 'The application was already sent');
      }
      o.onEvent?.({
        name: 'driver.application_submitted',
        accountId: auth.account.id,
        regionId: sent.regionId,
        transport: sent.transport,
      });
      return reply.send(respond(await store.getBundle(auth.account.id), rules));
    }),
  );
}
