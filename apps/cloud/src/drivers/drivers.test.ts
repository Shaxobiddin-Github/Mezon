import {
  CloudSettingsStore,
  type DriverApplicationRow,
  type DriverDocumentRow,
  PG_APP_ROLE_NAME,
  PG_PLATFORM_ROLE_NAME,
  createCloudPgPool,
  shouldRunPgTests,
  withPgAccountContext,
} from '@mezon/db-cloud';
import { type UnixMs, parseUuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { runCloudMigrations } from '../cli/migrate.js';
import { runSuperadminCommand } from '../cli/superadmin.js';
import { loadCloudConfig } from '../config.js';
import type { LoginCodeMessage, LoginCodeSender } from '../identity/code-sender.js';
import { totpCodeForStep, totpStepAt } from '../platform/totp.js';
import { buildCloudServer } from '../server.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import { DocumentBox, documentSlot, sniffContentType } from './document-box.js';
import { driverReviewAllowed } from './driver-review-routes.js';
import { DRIVER_SETTINGS, loadDriverRules } from './driver-settings.js';
import { evaluateApplication, fullYearsBetween } from './rules.js';

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment */
type Json = Record<string, any>;

const jpeg = (fill: number, size = 2048) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, fill)]);

describe('@mezon/cloud - driver registration: pure rules', () => {
  it('a document file opens only with the same key and for the same document', () => {
    const box = new DocumentBox('driver-documents-test-key-0123456789abcdef');
    const content = jpeg(7);
    const sealed = box.seal(content, documentSlot('acc-1', 'doc-1'));
    expect(sealed).not.toContain(content.toString('base64').slice(0, 40));
    expect(box.open(sealed, documentSlot('acc-1', 'doc-1'))?.equals(content)).toBe(true);
    // Copied onto another document's row, or read with another key, it stays closed.
    expect(box.open(sealed, documentSlot('acc-1', 'doc-2'))).toBeNull();
    const other = new DocumentBox('another-documents-test-key-0123456789abcdef');
    expect(other.open(sealed, documentSlot('acc-1', 'doc-1'))).toBeNull();
    expect(box.open('garbage', 'x')).toBeNull();
    expect(() => new DocumentBox('short')).toThrow();
  });

  it('recognises a file by its bytes, not by what the client says', () => {
    expect(sniffContentType(jpeg(1))).toBe('image/jpeg');
    expect(sniffContentType(Buffer.from('89504e470d0a1a0a0000', 'hex'))).toBe('image/png');
    expect(sniffContentType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(sniffContentType(Buffer.from('%PDF-1.7\n', 'latin1'))).toBe('application/pdf');
    expect(sniffContentType(Buffer.from('<html><script>', 'latin1'))).toBeNull();
    expect(sniffContentType(Buffer.alloc(0))).toBeNull();
  });

  it('a viewer reads, support and superadmin decide', () => {
    for (const role of ['viewer', 'support', 'superadmin', undefined, 'something_new']) {
      expect(driverReviewAllowed(role, 'GET')).toBe(true);
    }
    expect(driverReviewAllowed('viewer', 'POST')).toBe(false);
    expect(driverReviewAllowed('something_new', 'POST')).toBe(false);
    expect(driverReviewAllowed('support', 'POST')).toBe(true);
    expect(driverReviewAllowed('superadmin', 'POST')).toBe(true);
    // Before the roles migration every admin is a superadmin.
    expect(driverReviewAllowed(undefined, 'POST')).toBe(true);
  });

  it('counts full years', () => {
    expect(fullYearsBetween('2008-11-19', '2026-11-18')).toBe(17);
    expect(fullYearsBetween('2008-11-18', '2026-11-18')).toBe(18);
    expect(fullYearsBetween('2000-01-01', '2026-11-18')).toBe(26);
  });

  it('an approved driver stops working when a required document expires, not when a rule is added', async () => {
    const settings = {
      get: (definition: { defaultValue: unknown }) => Promise.resolve(definition.defaultValue),
    } as unknown as SettingsService;
    const rules = await loadDriverRules(settings);
    const application: DriverApplicationRow = {
      id: 'a',
      accountId: 'acc',
      phone: '+998901112233',
      status: 'approved',
      transport: 'bicycle',
      regionId: null,
      fullName: 'Ali Valiyev',
      birthDate: '1995-05-05',
      pinfl: '12345678901234',
      detailsJson: JSON.stringify({
        address: 'Kattaqo‘rg‘on',
        emergencyContact: { name: 'Vali', phone: '+998907776655' },
        taxStatus: 'self_employed',
      }),
      submitCount: 1,
      submittedAtMs: 1,
      decidedAtMs: 2,
      decidedBy: 'Root',
      reasonCode: null,
      reasonText: null,
      createdAtMs: 1,
      updatedAtMs: 2,
    };
    const doc = (kind: string, over: Partial<DriverDocumentRow> = {}): DriverDocumentRow => ({
      id: kind,
      applicationId: 'a',
      accountId: 'acc',
      kind,
      status: 'accepted',
      documentNumber: null,
      issuedOn: null,
      expiresOn: null,
      contentType: 'image/jpeg',
      sizeBytes: 10,
      sha256: 'x',
      reviewedAtMs: 2,
      reviewedBy: 'Root',
      rejectReason: null,
      createdAtMs: 1,
      ...over,
    });
    const documents = [
      doc('identity_document', { expiresOn: '2027-01-15' }),
      doc('selfie_with_document'),
      doc('self_employment'),
    ];
    const ok = evaluateApplication({ application, documents, rules, today: '2026-12-04' });
    expect(ok).toEqual({ problems: [], mayWork: true });

    // The last valid day is the expiry date itself.
    expect(
      evaluateApplication({ application, documents, rules, today: '2027-01-15' }).mayWork,
    ).toBe(true);
    const expired = evaluateApplication({ application, documents, rules, today: '2027-01-16' });
    expect(expired.mayWork).toBe(false);
    expect(expired.problems).toEqual([{ code: 'DOCUMENT_EXPIRED', subject: 'identity_document' }]);

    // A document the rules start to require later is a task for the driver, not a stop.
    const stricter = {
      ...rules,
      requiredDocuments: {
        ...rules.requiredDocuments,
        bicycle: [...rules.requiredDocuments.bicycle, 'medical_certificate'],
      },
    };
    const later = evaluateApplication({
      application,
      documents,
      rules: stricter,
      today: '2026-12-04',
    });
    expect(later.problems).toEqual([{ code: 'DOCUMENT_MISSING', subject: 'medical_certificate' }]);
    expect(later.mayWork).toBe(true);

    // Not approved means not working, whatever the documents say.
    expect(
      evaluateApplication({
        application: { ...application, status: 'blocked' },
        documents,
        rules,
        today: '2026-12-04',
      }).mayWork,
    ).toBe(false);
  });
});

/** Stands in for an SMS provider: remembers what it was asked to send. */
class RecordingSender implements LoginCodeSender {
  readonly channel = 'sms' as const;
  readonly sent: LoginCodeMessage[] = [];

  send(message: LoginCodeMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

const describePg = shouldRunPgTests() ? describe : describe.skip;

describePg('@mezon/cloud - driver registration and approval (issue #87)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let platformConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  const sender = new RecordingSender();
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_795_000_000_000n; // 2026-11-18
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const REGION = '01940000-0000-7000-8000-000000000003';
  const platformSecret = 'platform-test-jwt-secret-at-least-32-chars';
  const adminPassword = 'Superadmin-test-password-1';
  const totpSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const actor = { id: 'test', name: 'Test' };
  let deviceSeq = 0;

  const call = async (
    method: 'GET' | 'PUT' | 'POST',
    url: string,
    token: string | null,
    payload?: unknown,
  ) => {
    const res = await server.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    const isJson = String(res.headers['content-type'] ?? '').includes('json');
    return {
      status: res.statusCode,
      body: (isJson && res.payload ? JSON.parse(res.payload) : {}) as Json,
      raw: res.rawPayload,
      headers: res.headers,
    };
  };
  const driver = (
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    token: string | null,
    p?: unknown,
  ) => call(method, `/api/v1/driver${path}`, token, p);
  const staff = (method: 'GET' | 'POST', path: string, token: string | null, p?: unknown) =>
    call(method, `/api/v1/platform/drivers${path}`, token, p);

  /** Full sign-in of one phone on a fresh device; returns the account access token. */
  const signIn = async (phone: string): Promise<string> => {
    deviceSeq += 1;
    const deviceId = `device-${String(deviceSeq).padStart(12, '0')}`;
    const asked = await call('POST', '/api/v1/account/login/code', null, { phone, deviceId });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const verified = await call('POST', '/api/v1/account/login/verify', null, {
      challengeId: asked.body.challengeId,
      code: sender.sent[sender.sent.length - 1]?.code,
      deviceId,
      platform: 'android',
      deviceName: 'Test phone',
    });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    return verified.body.tokens.accessToken as string;
  };

  /** Each platform sign-in needs a fresh TOTP step (a code is accepted once). */
  let addressCounter = 0;
  const staffToken = async (): Promise<string> => {
    now += 31_000n;
    addressCounter += 1;
    const res = await server.inject({
      method: 'POST',
      url: '/api/v1/platform/auth/login',
      payload: {
        login: 'root',
        password: adminPassword,
        code: totpCodeForStep(totpSecret, totpStepAt(clock.nowMs())),
      },
      remoteAddress: `10.9.0.${String(addressCounter)}`,
    });
    expect(res.statusCode, res.payload).toBe(200);
    return (JSON.parse(res.payload) as { accessToken: string }).accessToken;
  };

  const form = (over: Json = {}) => ({
    transport: 'bicycle',
    regionId: REGION,
    fullName: 'Ali Valiyev',
    birthDate: '1995-05-05',
    pinfl: '31234567890123',
    details: {
      address: "Kattaqo'rg'on, Mustaqillik 12",
      emergencyContact: { name: 'Vali Valiyev', phone: '+998907776655' },
      taxStatus: 'self_employed',
    },
    ...over,
  });
  const upload = (token: string, kind: string, content: Buffer, over: Json = {}) =>
    driver('POST', '/application/documents', token, {
      kind,
      contentType: 'image/jpeg',
      dataBase64: content.toString('base64'),
      ...over,
    });
  const uploadAll = async (token: string) => {
    const a = await upload(token, 'identity_document', jpeg(1), {
      documentNumber: 'AB1234567',
      expiresOn: '2027-01-15',
    });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect((await upload(token, 'selfie_with_document', jpeg(2))).status).toBe(201);
    expect((await upload(token, 'self_employment', jpeg(3))).status).toBe(201);
  };
  const acceptAll = async (token: string, applicationId: string) => {
    const detail = await staff('GET', `/applications/${applicationId}`, token);
    for (const d of detail.body.documents as Json[]) {
      const res = await staff('POST', `/documents/${String(d.id)}/review`, token, {
        decision: 'accept',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
  };
  const q = async <T extends Record<string, unknown>>(sql: string, args: unknown[] = []) =>
    (await adminConn.pool.query<T>(sql, args)).rows;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-drivers-app-password-1234567890';
    const platformPw = 'test-drivers-platform-password-123456';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await runCloudMigrations(container.getConnectionUri(), {
      MEZON_APP_DB_PASSWORD: appPw,
      MEZON_PLATFORM_DB_PASSWORD: platformPw,
    });
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    const platformUri = new URL(container.getConnectionUri());
    platformUri.username = PG_PLATFORM_ROLE_NAME;
    platformUri.password = platformPw;
    platformConn = createCloudPgPool({ connectionString: platformUri.toString() });

    await runSuperadminCommand(
      'create',
      { login: 'root', name: 'Root Admin' },
      {
        pool: platformConn.pool,
        platformSecret,
        nowMs: clock.nowMs(),
        log: () => undefined,
        generatePassword: () => adminPassword,
        generateSecret: () => totpSecret,
      },
    );
    settings = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock,
      secretBox: null,
      cacheTtlMs: 0,
    });
    server = await buildCloudServer({
      config: loadCloudConfig({
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: 'test-jwt-secret-that-is-long-enough-123456',
        NODE_ENV: 'test',
        CORS_ORIGINS: 'http://localhost:5173',
        PLATFORM_DATABASE_URL: platformUri.toString(),
        PLATFORM_JWT_SECRET: platformSecret,
        SETTINGS_SECRET_KEY: 'settings-secret-key-for-tests-0123456789',
      }),
      conn: appConn,
      platformConn,
      idGen,
      clock,
      loginCodeSender: sender,
      identityPolicy: { codeRequestsPerMinutePerIp: 1000, verifyRequestsPerMinutePerIp: 1000 },
      settingsCacheTtlMs: 0,
    });
  }, 180_000);

  afterAll(async () => {
    await server?.close();
    await platformConn?.pool.end();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  let ali = '';
  let aliApplicationId = '';

  it('is closed until the setting opens it, and then only in that region', async () => {
    ali = await signIn('+998901110001');
    expect((await driver('GET', '/application', null)).status).toBe(401);
    expect((await driver('GET', '/application', 'not-a-token')).status).toBe(401);

    const closed = await driver('GET', `/registration/rules?regionId=${REGION}`, ali);
    expect(closed.status).toBe(200);
    expect(closed.body.enabled).toBe(false);
    const refused = await driver('PUT', '/application', ali, form());
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('DRIVER_REGISTRATION_OFF');
    expect((await driver('GET', '/application', ali)).body.application).toBeNull();

    await settings.set({
      key: DRIVER_SETTINGS.registrationEnabled.key,
      scope: { kind: 'region', id: REGION },
      value: true,
      actor,
    });
    const open = await driver('GET', `/registration/rules?regionId=${REGION}`, ali);
    expect(open.body.enabled).toBe(true);
    expect(open.body.requiredDocuments.bicycle).toEqual([
      'identity_document',
      'selfie_with_document',
      'self_employment',
    ]);
    expect(open.body.requiredDocuments.taxi).toContain('taxi_licence');
    // Everywhere else it is still closed.
    expect((await driver('GET', '/registration/rules', ali)).body.enabled).toBe(false);
    expect((await driver('PUT', '/application', ali, form({ regionId: null }))).status).toBe(403);
  });

  it('saves a draft and says exactly what is still missing', async () => {
    const bad = await driver('PUT', '/application', ali, form({ pinfl: '123' }));
    expect(bad.status).toBe(400);
    const unknownRegion = await driver(
      'PUT',
      '/application',
      ali,
      form({ regionId: '01940000-0000-7000-8000-00000000ffff' }),
    );
    expect(unknownRegion.status).toBe(400);

    const saved = await driver('PUT', '/application', ali, form({ birthDate: null, details: {} }));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.application.status).toBe('draft');
    aliApplicationId = saved.body.application.id as string;
    const codes = (saved.body.problems as Json[]).map((p) => `${p.code}:${p.subject}`);
    expect(codes).toEqual([
      'FIELD_MISSING:birthDate',
      'FIELD_MISSING:address',
      'FIELD_MISSING:emergencyContact',
      'FIELD_MISSING:taxStatus',
      'DOCUMENT_MISSING:identity_document',
      'DOCUMENT_MISSING:selfie_with_document',
      'DOCUMENT_MISSING:self_employment',
    ]);
    const early = await driver('POST', '/application/submit', ali);
    expect(early.status).toBe(422);
    expect(early.body.code).toBe('APPLICATION_INCOMPLETE');

    // Too young by the setting (18 by default).
    const young = await driver('PUT', '/application', ali, form({ birthDate: '2010-01-01' }));
    expect((young.body.problems as Json[]).map((p) => p.code)).toContain('TOO_YOUNG');

    const full = await driver('PUT', '/application', ali, form());
    expect(full.status).toBe(200);
    expect(full.body.application.id).toBe(aliApplicationId);
    expect(full.body.application.details.taxStatus).toBe('self_employed');
    // A draft is not shown to staff.
    const token = await staffToken();
    expect((await staff('GET', '/applications', token)).body.applications).toEqual([]);
  });

  it('accepts only real, allowed, unexpired files and stores them encrypted', async () => {
    const wrongKind = await upload(ali, 'no_such_kind', jpeg(1));
    expect(wrongKind.body.code).toBe('UNKNOWN_DOCUMENT_KIND');
    const html = await upload(
      ali,
      'selfie_with_document',
      Buffer.from('<script>alert(1)</script>'),
    );
    expect(html.body.code).toBe('FILE_CONTENT_MISMATCH');
    const svg = await upload(ali, 'selfie_with_document', jpeg(1), {
      contentType: 'image/svg+xml',
    });
    expect(svg.body.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const noExpiry = await upload(ali, 'identity_document', jpeg(1));
    expect(noExpiry.body.code).toBe('DOCUMENT_EXPIRY_MISSING');
    const expired = await upload(ali, 'identity_document', jpeg(1), { expiresOn: '2026-11-17' });
    expect(expired.body.code).toBe('DOCUMENT_EXPIRED');

    await settings.set({
      key: DRIVER_SETTINGS.maxFileBytes.key,
      scope: { kind: 'platform', id: null },
      value: 100 * 1024,
      actor,
    });
    const big = await upload(ali, 'selfie_with_document', jpeg(1, 150 * 1024));
    expect(big.status).toBe(413);
    expect(big.body.details.maxFileBytes).toBe(100 * 1024);

    await uploadAll(ali);
    const state = await driver('GET', '/application', ali);
    expect(state.body.problems).toEqual([]);
    expect((state.body.documents as Json[]).map((d) => `${d.kind}:${d.status}`)).toEqual([
      'identity_document:uploaded',
      'self_employment:uploaded',
      'selfie_with_document:uploaded',
    ]);

    // What lies in the database is not the picture.
    const files = await q<{ content_sealed: string }>(
      'SELECT content_sealed FROM driver_document_files',
    );
    expect(files).toHaveLength(3);
    for (const f of files) {
      expect(f.content_sealed.startsWith('v1.')).toBe(true);
      expect(Buffer.from(f.content_sealed.slice(3), 'base64').includes(Buffer.alloc(64, 1))).toBe(
        false,
      );
    }
  });

  it('keeps one driver away from another, also at the database level', async () => {
    const bobur = await signIn('+998901110002');
    expect((await driver('GET', '/application', bobur)).body.application).toBeNull();

    // The runtime role without an account context sees nothing at all.
    for (const table of ['driver_applications', 'driver_documents', 'driver_document_files']) {
      const res = await appConn.pool.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect((res.rows[0] as { n: number }).n, table).toBe(0);
    }
    const [{ account_id: aliAccount }] = await q<{ account_id: string }>(
      'SELECT account_id FROM driver_applications',
    );
    const [{ id: otherAccount }] = await q<{ id: string }>(
      `SELECT id FROM accounts WHERE phone = '+998901110002'`,
    );
    const seen = await withPgAccountContext(appConn.pool, parseUuidV7(otherAccount), (_tx, c) =>
      c.query('SELECT 1 FROM driver_applications'),
    );
    expect(seen.rows).toHaveLength(0);
    // And it cannot write a row for someone else.
    await expect(
      withPgAccountContext(appConn.pool, parseUuidV7(otherAccount), (_tx, c) =>
        c.query(`UPDATE driver_applications SET status = 'approved' WHERE account_id = $1`, [
          aliAccount,
        ]),
      ).then((r) => r.rowCount),
    ).resolves.toBe(0);
    // The runtime role never deletes or rewrites history.
    await expect(
      withPgAccountContext(appConn.pool, parseUuidV7(aliAccount), (_tx, c) =>
        c.query('DELETE FROM driver_application_events'),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('submits, locks the form, and staff return it with a reason from the list', async () => {
    const sent = await driver('POST', '/application/submit', ali);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.application.status).toBe('submitted');
    expect(sent.body.mayWork).toBe(false);
    expect((await driver('PUT', '/application', ali, form())).body.code).toBe('APPLICATION_LOCKED');
    expect((await upload(ali, 'selfie_with_document', jpeg(9))).body.code).toBe(
      'APPLICATION_LOCKED',
    );
    expect((await driver('POST', '/application/submit', ali)).status).toBe(409);

    // Only platform staff reach the review side.
    expect((await staff('GET', '/applications', null)).status).toBe(401);
    expect((await staff('GET', '/applications', ali)).status).toBe(401);
    const token = await staffToken();
    const list = await staff('GET', '/applications?status=submitted', token);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.applications).toHaveLength(1);
    expect(list.body.applications[0]).toMatchObject({
      id: aliApplicationId,
      phone: '+998901110001',
      fullName: 'Ali Valiyev',
      pendingDocuments: 3,
    });
    expect((await staff('GET', '/applications?q=valiy', token)).body.applications).toHaveLength(1);
    expect((await staff('GET', '/applications?q=nobody', token)).body.applications).toHaveLength(0);
    expect((await staff('GET', '/applications?status=draft', token)).status).toBe(400);

    const detail = await staff('GET', `/applications/${aliApplicationId}`, token);
    expect(detail.body.application.pinfl).toBe('31234567890123');
    expect(detail.body.rejectReasons.length).toBeGreaterThan(0);

    // Approval waits until every required document was looked at.
    const tooEarly = await staff('POST', `/applications/${aliApplicationId}/approve`, token, {});
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.code).toBe('DOCUMENTS_NOT_REVIEWED');

    // Staff open the file: the bytes are the uploaded ones and the view is on record.
    const selfie = (detail.body.documents as Json[]).find((d) => d.kind === 'selfie_with_document');
    const file = await staff('GET', `/documents/${String(selfie?.id)}/file`, token);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['cache-control']).toBe('no-store');
    expect(file.raw.equals(jpeg(2))).toBe(true);
    const views = await q(
      `SELECT 1 FROM platform_audit_log WHERE action = 'driver.document_view' AND target_id = $1`,
      [selfie?.id],
    );
    expect(views).toHaveLength(1);

    const rejectedDoc = await staff('POST', `/documents/${String(selfie?.id)}/review`, token, {
      decision: 'reject',
      reason: "Yuz ko'rinmaydi",
    });
    expect(rejectedDoc.status).toBe(200);
    expect(
      (
        await staff('POST', `/documents/${String(selfie?.id)}/review`, token, {
          decision: 'reject',
        })
      ).status,
    ).toBe(400);

    const unknown = await staff('POST', `/applications/${aliApplicationId}/reject`, token, {
      reasonCode: 'made_up',
    });
    expect(unknown.body.code).toBe('UNKNOWN_REASON');
    const silent = await staff('POST', `/applications/${aliApplicationId}/reject`, token, {
      reasonCode: 'other',
    });
    expect(silent.body.code).toBe('REASON_TEXT_REQUIRED');
    const returned = await staff('POST', `/applications/${aliApplicationId}/reject`, token, {
      reasonCode: 'document_unreadable',
      reasonText: 'Rasmni qayta oling',
    });
    expect(returned.status, JSON.stringify(returned.body)).toBe(200);
    expect(returned.body.application.status).toBe('rejected');
    expect(returned.body.application.decidedBy).toBe('Root Admin');
    // A decision cannot be made twice.
    expect(
      (
        await staff('POST', `/applications/${aliApplicationId}/reject`, token, {
          reasonCode: 'document_unreadable',
        })
      ).status,
    ).toBe(409);

    // The driver sees why, without the staff member's name.
    const mine = await driver('GET', '/application', ali);
    expect(mine.body.application).toMatchObject({
      status: 'rejected',
      reasonCode: 'document_unreadable',
      reasonText: 'Rasmni qayta oling',
    });
    expect(JSON.stringify(mine.body)).not.toContain('Root Admin');
    expect(mine.body.problems).toEqual([
      { code: 'DOCUMENT_REJECTED', subject: 'selfie_with_document' },
    ]);
    expect((await driver('POST', '/application/submit', ali)).status).toBe(422);
    // No driver role yet.
    expect(await q(`SELECT 1 FROM account_memberships WHERE kind = 'driver'`)).toHaveLength(0);
  });

  it('a corrected application is approved and the account gets its driver role', async () => {
    expect((await upload(ali, 'selfie_with_document', jpeg(4))).status).toBe(201);
    const resent = await driver('POST', '/application/submit', ali);
    expect(resent.status, JSON.stringify(resent.body)).toBe(200);
    expect(resent.body.application).toMatchObject({ status: 'submitted', submitCount: 2 });
    expect(resent.body.application.reasonCode).toBeNull();

    const token = await staffToken();
    await acceptAll(token, aliApplicationId);
    const approved = await staff('POST', `/applications/${aliApplicationId}/approve`, token, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.application.status).toBe('approved');
    expect(approved.body.mayWork).toBe(true);
    // The old selfie is kept as a superseded version, not overwritten.
    expect(
      await q(`SELECT 1 FROM driver_documents WHERE kind = 'selfie_with_document'`),
    ).toHaveLength(2);

    const mine = await driver('GET', '/application', ali);
    expect(mine.body.mayWork).toBe(true);
    expect((mine.body.history as Json[]).map((h) => h.action)).toEqual(
      expect.arrayContaining(['submitted', 'rejected', 'approved', 'document_rejected']),
    );
    const me = await call('GET', '/api/v1/account/me', ali);
    expect((me.body.memberships as Json[]).map((m) => `${m.kind}:${m.status}`)).toContain(
      'driver:active',
    );
    const audit = await q<{ action: string }>(
      `SELECT action FROM platform_audit_log WHERE action LIKE 'driver.%' AND outcome = 'ok'`,
    );
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['driver.reject', 'driver.approve', 'driver.document_accept']),
    );
  });

  it('one person cannot be approved under two accounts', async () => {
    const twin = await signIn('+998901110003');
    expect(
      (await driver('PUT', '/application', twin, form({ fullName: 'Ali Ikkinchi' }))).status,
    ).toBe(200);
    await uploadAll(twin);
    const sent = await driver('POST', '/application/submit', twin);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const twinId = sent.body.application.id as string;
    const token = await staffToken();
    await acceptAll(token, twinId);
    const refused = await staff('POST', `/applications/${twinId}/approve`, token, {});
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('DUPLICATE_PERSON');
    expect(refused.body.details.applicationId).toBe(aliApplicationId);
  });

  it('a blocked driver may not work until staff lift the block', async () => {
    const token = await staffToken();
    const noReason = await staff('POST', `/applications/${aliApplicationId}/block`, token, {});
    expect(noReason.status).toBe(400);
    const blocked = await staff('POST', `/applications/${aliApplicationId}/block`, token, {
      reasonCode: 'fraud',
      reasonText: 'Soxta joylashuv ilovasi',
    });
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(200);
    expect(blocked.body.application.status).toBe('blocked');
    expect(blocked.body.mayWork).toBe(false);

    const mine = await driver('GET', '/application', ali);
    expect(mine.body.mayWork).toBe(false);
    expect(mine.body.application.reasonCode).toBe('fraud');
    expect((await upload(ali, 'selfie_with_document', jpeg(5))).body.code).toBe(
      'APPLICATION_LOCKED',
    );
    const me = await call('GET', '/api/v1/account/me', ali);
    expect((me.body.memberships as Json[]).map((m) => `${m.kind}:${m.status}`)).toContain(
      'driver:blocked',
    );
    // Blocking is for approved drivers only.
    expect(
      (
        await staff('POST', `/applications/${aliApplicationId}/block`, token, {
          reasonCode: 'fraud',
        })
      ).status,
    ).toBe(409);

    const lifted = await staff('POST', `/applications/${aliApplicationId}/unblock`, token, {
      note: "E'tiroz qabul qilindi",
    });
    expect(lifted.status).toBe(200);
    expect(lifted.body.mayWork).toBe(true);
    expect(
      await q(`SELECT 1 FROM account_memberships WHERE kind = 'driver' AND status = 'active'`),
    ).toHaveLength(1);
  });

  it('an approved driver renews a document and stops when one expires', async () => {
    // Renewal is possible while approved; the new file waits for review without stopping work.
    const renewed = await upload(ali, 'self_employment', jpeg(6));
    expect(renewed.status).toBe(201);
    expect(renewed.body.mayWork).toBe(true);

    // 90 days later the identity document (valid until 2027-01-15) has expired.
    now += 90n * 86_400_000n;
    const later = await signIn('+998901110001');
    const state = await driver('GET', '/application', later);
    expect(state.body.application.status).toBe('approved');
    expect(state.body.mayWork).toBe(false);
    expect(state.body.problems).toEqual([
      { code: 'DOCUMENT_EXPIRED', subject: 'identity_document' },
    ]);
    const fresh = await upload(later, 'identity_document', jpeg(8), { expiresOn: '2036-01-01' });
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(201);
    expect(fresh.body.mayWork).toBe(true);
  });
});
