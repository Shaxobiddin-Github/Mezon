import {
  type LegalConsentRow,
  type LegalVersionRow,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
  withPgAccountContext,
} from '@mezon/db-cloud';
import { type UnixMs, parseUuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { runLegalCommand } from '../cli/legal.js';
import { runSettingsCommand } from '../cli/settings.js';
import { loadCloudConfig } from '../config.js';
import type { LoginCodeMessage, LoginCodeSender } from '../identity/code-sender.js';
import { buildCloudServer } from '../server.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { LEGAL_PLACEHOLDERS } from './legal-placeholders.js';
import { legalContentHash, resolveConsentState } from './legal-service.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;
const DAY = 86_400_000n;

function version(n: number, effectiveFromMs: bigint, requiresReconsent = true): LegalVersionRow {
  return {
    id: `v${String(n)}`,
    kind: 'public_offer',
    version: n,
    status: 'published',
    titleJson: '{}',
    bodyJson: '{}',
    changeSummaryJson: null,
    contentHash: 'h',
    requiresReconsent,
    effectiveFromMs,
    createdAtMs: 0n,
    createdByName: 't',
    publishedAtMs: 0n,
    publishedByName: 't',
    withdrawnAtMs: null,
  };
}

function consent(n: number, acceptedAtMs = 0n): LegalConsentRow {
  return {
    id: `c${String(n)}`,
    documentVersionId: `v${String(n)}`,
    kind: 'public_offer',
    version: n,
    contentHash: 'h',
    acceptedAtMs,
    locale: 'uz-Latn',
    context: 'prompt',
  };
}

describe('@mezon/cloud - legal: where an account stands on a document', () => {
  const base = { graceMs: 14n * DAY, accountCreatedAtMs: 0n };

  it('has nothing to ask while no version is in force', () => {
    expect(resolveConsentState({ ...base, versions: [], consents: [], nowMs: 100n })).toBeNull();
    expect(
      resolveConsentState({ ...base, versions: [version(1, 500n)], consents: [], nowMs: 100n }),
    ).toBeNull();
  });

  it('blocks a new account at once, an older account only after the grace period', () => {
    const versions = [version(1, 100n * DAY)];
    const fresh = resolveConsentState({
      versions,
      consents: [],
      nowMs: 200n * DAY,
      graceMs: 14n * DAY,
      accountCreatedAtMs: 200n * DAY,
    });
    expect(fresh).toMatchObject({ accepted: false, blocking: true });

    const older = { ...base, versions, consents: [] };
    expect(resolveConsentState({ ...older, nowMs: 105n * DAY })).toMatchObject({
      accepted: false,
      blocking: false,
      dueAtMs: 114n * DAY,
    });
    expect(resolveConsentState({ ...older, nowMs: 114n * DAY })?.blocking).toBe(true);
  });

  it('keeps a consent through a minor edit and asks again after a material one', () => {
    const minor = [version(1, 10n), version(2, 20n, false)];
    const afterMinor = resolveConsentState({
      ...base,
      versions: minor,
      consents: [consent(1)],
      nowMs: 30n,
    });
    expect(afterMinor).toMatchObject({ accepted: true, acceptedVersion: 1 });
    expect(afterMinor?.current.version).toBe(2);

    const material = [...minor, version(3, 40n)];
    expect(
      resolveConsentState({ ...base, versions: material, consents: [consent(1)], nowMs: 50n }),
    ).toMatchObject({ accepted: false, blocking: false, dueAtMs: 40n + 14n * DAY });
    // Version 3 is published but not in force yet: the old consent still holds, and accepting
    // the new text early already counts.
    expect(
      resolveConsentState({ ...base, versions: material, consents: [consent(1)], nowMs: 35n })
        ?.accepted,
    ).toBe(true);
    expect(
      resolveConsentState({ ...base, versions: material, consents: [consent(3)], nowMs: 50n })
        ?.accepted,
    ).toBe(true);
  });

  it('does not count a consent to a version that was withdrawn', () => {
    // The withdrawn version 2 is simply not in the list of published versions.
    const state = resolveConsentState({
      ...base,
      versions: [version(1, 10n)],
      consents: [consent(2)],
      nowMs: 30n,
    });
    expect(state).toMatchObject({ accepted: false, acceptedVersion: null });
  });

  it('hashes the text, registers its settings and ships a placeholder for each document', () => {
    expect(legalContentHash('a', 'b')).toMatch(/^[0-9a-f]{64}$/);
    expect(legalContentHash('a', 'b')).not.toBe(legalContentHash('a', 'c'));
    const registry = createSettingsRegistry();
    expect(registry.setting('legal.consent.enabled')?.defaultValue).toBe(false);
    const required = registry.setting('legal.consent.required_documents')?.defaultValue as Record<
      string,
      string[]
    >;
    const kinds = new Set(LEGAL_PLACEHOLDERS.map((p) => p.kind));
    for (const kind of Object.values(required).flat()) expect(kinds.has(kind), kind).toBe(true);
    for (const p of LEGAL_PLACEHOLDERS) expect(p.body['uz-Latn']).toContain('LOYIHA');
  });
});

class RecordingSender implements LoginCodeSender {
  readonly channel = 'sms' as const;
  readonly sent: LoginCodeMessage[] = [];
  send(message: LoginCodeMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
  lastCode(): string {
    const last = this.sent[this.sent.length - 1];
    if (!last) throw new Error('No code was sent');
    return last.code;
  }
}

interface Json {
  [key: string]: unknown;
}

describePg('@mezon/cloud - legal documents and consent registry (phase 0)', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  const sender = new RecordingSender();
  let now = 1_795_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const advanceDays = (days: number) => {
    now += BigInt(days) * DAY;
  };
  let deviceSeq = 0;

  const call = async (method: 'GET' | 'POST', url: string, payload?: Json, token?: string) => {
    const res = await server.inject({
      method,
      url: `/api/v1${url}`,
      ...(payload ? { payload } : {}),
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    });
    return { status: res.statusCode, body: JSON.parse(res.payload) as Json };
  };

  const signIn = async (phone: string, acceptedLegalVersionIds?: string[]) => {
    now += 120_000n;
    const deviceId = `device-${String((deviceSeq += 1)).padStart(12, '0')}`;
    const asked = await call('POST', '/account/login/code', { phone, deviceId });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    const verified = await call('POST', '/account/login/verify', {
      challengeId: asked.body.challengeId,
      code: sender.lastCode(),
      deviceId,
      platform: 'android',
      ...(acceptedLegalVersionIds ? { acceptedLegalVersionIds } : {}),
    });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    return {
      body: verified.body,
      token: (verified.body.tokens as { accessToken: string }).accessToken,
      accountId: (verified.body.account as { id: string }).id,
    };
  };

  const lines: string[] = [];
  const legal = (command: string, args: Record<string, string> = {}, file?: Json) =>
    runLegalCommand(command, args, {
      pool: appConn.pool,
      nowMs: clock.nowMs,
      log: (line) => lines.push(line),
      readFile: () => JSON.stringify(file),
    });
  const setting = (key: string, value: unknown) =>
    runSettingsCommand(
      'set',
      { key, value: JSON.stringify(value) },
      { pool: appConn.pool, nowMs: clock.nowMs, log: () => undefined },
    );
  const customerDocs = async (locale = 'uz-Latn') =>
    (await call('GET', `/legal/documents?audience=customer&locale=${locale}`)).body
      .documents as Json[];
  const ids = (docs: Json[]) => docs.map((d) => String(d.versionId));
  const offer = (docs: Json[]) => docs.find((d) => d.kind === 'public_offer');

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-legal-app-password-1234567890';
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
      idGen: new DeterministicUuidV7Generator(),
      clock,
      loginCodeSender: sender,
      identityPolicy: { codeRequestsPerMinutePerIp: 1000, verifyRequestsPerMinutePerIp: 1000 },
      settingsCacheTtlMs: 0,
    });
  }, 120_000);

  afterAll(async () => {
    // Measurement events of the last sign-in are written without being awaited: let them land
    // before the pool closes.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('asks nobody anything while it is switched off, even with published documents', async () => {
    await legal('seed');
    expect(lines.join('\n')).toContain('public_offer');
    await legal('seed');
    expect(lines[lines.length - 1]).toContain('nothing to add');
    for (const kind of ['public_offer', 'privacy_policy', 'dispute_rules']) {
      await legal('publish', { kind, by: 'Test yurist' });
    }

    const list = await call('GET', '/legal/documents?audience=customer');
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ enabled: false, documents: [] });
    expect((await call('GET', '/legal/documents/public_offer')).status).toBe(404);

    const signed = await signIn('901110001');
    expect(signed.body).not.toHaveProperty('legalConsentRequired');
    const status = await call('GET', '/legal/consents', undefined, signed.token);
    expect(status.body).toMatchObject({ enabled: false, consentRequired: false, documents: [] });
  });

  it('shows the documents of a role in the asked language once switched on', async () => {
    await setting('legal.consent.enabled', true);
    const docs = await customerDocs('ru');
    expect(docs.map((d) => d.kind)).toEqual(['privacy_policy', 'dispute_rules', 'public_offer']);
    expect(offer(docs)).toMatchObject({ version: 1, locale: 'ru' });
    expect(String(offer(docs)?.title)).toContain('оферта');
    // No Cyrillic-Uzbek text was written: the reader gets the mandatory Latin one.
    expect(offer(await customerDocs('uz-Cyrl'))?.locale).toBe('uz-Latn');

    const one = await call('GET', '/legal/documents/public_offer?locale=ru');
    expect(one.status).toBe(200);
    expect(String(one.body.body)).toContain('ПРОЕКТ');
    expect(one.body.contentHash).toBe(offer(docs)?.contentHash);
    // The driver agreement is still a draft: nobody can be asked to accept it.
    const driver = await call('GET', '/legal/documents?audience=driver');
    expect((driver.body.documents as Json[]).map((d) => d.kind)).toEqual([
      'privacy_policy',
      'dispute_rules',
    ]);
    expect((await call('GET', '/legal/documents/driver_agreement')).status).toBe(404);
    expect((await call('GET', '/legal/documents?audience=nobody')).status).toBe(400);
  });

  it('records what was ticked on the sign-in screen', async () => {
    const docs = await customerDocs();
    const signed = await signIn('901110002', ids(docs));
    expect(signed.body.isNewAccount).toBe(true);
    expect(signed.body.legalConsentRequired).toBe(false);

    const status = await call('GET', '/legal/consents', undefined, signed.token);
    expect(status.body).toMatchObject({ enabled: true, consentRequired: false, blocking: false });
    for (const d of status.body.documents as Json[]) {
      expect(d).toMatchObject({ accepted: true, acceptedVersion: 1, acceptedAtMs: Number(now) });
    }

    const rows = await withPgAccountContext(
      appConn.pool,
      parseUuidV7(signed.accountId),
      async (_db, client) =>
        (
          await client.query<{ kind: string; context: string; content_hash: string; ip: string }>(
            'SELECT kind, context, content_hash, ip FROM legal_consents ORDER BY kind',
          )
        ).rows,
    );
    expect(rows.map((r) => r.kind)).toEqual(['dispute_rules', 'privacy_policy', 'public_offer']);
    expect(rows.every((r) => r.context === 'sign_in' && r.ip !== '')).toBe(true);
    expect(rows[2]?.content_hash).toBe(offer(docs)?.contentHash);
  });

  it('asks an account that ticked nothing, and takes the consent afterwards', async () => {
    const signed = await signIn('901110003', ['01940000-0000-7000-8000-00000000dead']);
    expect(signed.body.legalConsentRequired).toBe(true);
    const before = await call('GET', '/legal/consents', undefined, signed.token);
    expect(before.body).toMatchObject({ consentRequired: true, blocking: true });
    expect((before.body.documents as Json[]).every((d) => d.accepted === false)).toBe(true);

    expect((await call('GET', '/legal/consents')).status).toBe(401);
    const unknown = await call(
      'POST',
      '/legal/consents',
      { versionIds: ['01940000-0000-7000-8000-00000000dead'] },
      signed.token,
    );
    expect(unknown.status).toBe(400);
    expect(unknown.body.code).toBe('LEGAL_VERSION_UNKNOWN');
    expect((await call('POST', '/legal/consents', { versionIds: [] }, signed.token)).status).toBe(
      400,
    );

    const docs = before.body.documents as Json[];
    const partly = await call(
      'POST',
      '/legal/consents',
      { versionIds: [ids(docs)[0]] },
      signed.token,
    );
    expect(partly.body).toMatchObject({ consentRequired: true });
    const done = await call('POST', '/legal/consents', { versionIds: ids(docs) }, signed.token);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ consentRequired: false, blocking: false });
    expect((done.body.documents as Json[]).every((d) => d.accepted === true)).toBe(true);
  });

  it('keeps consents through a minor edit and asks again, with a grace period, after a new version', async () => {
    const draft = (text: string, requiresReconsent: boolean) =>
      legal(
        'draft',
        { file: 'doc.json' },
        {
          kind: 'public_offer',
          title: { 'uz-Latn': 'Ommaviy oferta' },
          body: { 'uz-Latn': text },
          changeSummary: { 'uz-Latn': 'Yetkazish haqi bandi yangilandi' },
          requiresReconsent,
        },
      );

    await draft('Ikkinchi tahrir: imlo xatosi tuzatildi.', false);
    await draft('Ikkinchi tahrir: imlo xatolari tuzatildi.', false);
    await legal('publish', { kind: 'public_offer' });
    let signed = await signIn('901110002');
    expect(signed.body.legalConsentRequired).toBe(false);
    let status = await call('GET', '/legal/consents', undefined, signed.token);
    expect(offer(status.body.documents as Json[])).toMatchObject({
      version: 2,
      accepted: true,
      acceptedVersion: 1,
    });

    await draft('Uchinchi tahrir: yetkazish haqi qoidasi ozgardi.', true);
    await legal('publish', { kind: 'public_offer' });
    signed = await signIn('901110002');
    expect(signed.body.legalConsentRequired).toBe(true);
    status = await call('GET', '/legal/consents', undefined, signed.token);
    expect(status.body).toMatchObject({ consentRequired: true, blocking: false });
    const pending = offer(status.body.documents as Json[]);
    expect(pending).toMatchObject({ version: 3, accepted: false, acceptedVersion: 1 });
    const text = await call('GET', '/legal/documents/public_offer');
    expect(text.body.changeSummary).toBe('Yetkazish haqi bandi yangilandi');
    expect((await call('GET', '/legal/documents/public_offer?version=1')).body.version).toBe(1);

    // The grace period is a setting; once it is over the document blocks.
    advanceDays(15);
    signed = await signIn('901110002');
    status = await call('GET', '/legal/consents', undefined, signed.token);
    expect(status.body).toMatchObject({ consentRequired: true, blocking: true });
    await setting('legal.consent.reconsent_grace_days', 30);
    status = await call('GET', '/legal/consents', undefined, signed.token);
    expect(status.body.blocking).toBe(false);

    const done = await call(
      'POST',
      '/legal/consents',
      { versionIds: [String(pending?.versionId)] },
      signed.token,
    );
    expect(done.body).toMatchObject({ consentRequired: false, blocking: false });
    expect(offer(done.body.documents as Json[])).toMatchObject({ acceptedVersion: 3 });
  });

  it('publishes by the rules: no draft, no past date, notice period, withdrawal', async () => {
    await expect(legal('publish', { kind: 'public_offer' })).rejects.toThrow(/No draft/);
    await expect(
      legal('draft', { file: 'doc.json' }, { kind: 'Bad Kind', title: {}, body: {} }),
    ).rejects.toThrow(/not valid/);

    await legal(
      'draft',
      { file: 'doc.json' },
      {
        kind: 'staff_rules',
        title: { 'uz-Latn': 'Ichki tartib' },
        body: { 'uz-Latn': 'Yangi matn.' },
      },
    );
    await expect(
      legal('publish', { kind: 'staff_rules', from: '2020-01-01T00:00:00Z' }),
    ).rejects.toThrow(/past/);
    await setting('legal.documents.min_notice_days', 10);
    await expect(legal('publish', { kind: 'staff_rules' })).rejects.toThrow(/10 days/);
    await legal('publish', { kind: 'staff_rules', urgent: 'yes' });
    await setting('legal.documents.min_notice_days', 0);

    await legal('list', { kind: 'staff_rules' });
    const published = lines.filter((l) => l.startsWith('staff_rules v1  published')).pop();
    const id = published?.split('id ')[1] ?? '';
    await legal('withdraw', { id });
    await expect(legal('withdraw', { id })).rejects.toThrow(/No published/);
    await legal('show', { kind: 'staff_rules' });
    expect(lines.join('\n')).toContain('Yangi matn.');
    await expect(legal('nonsense')).rejects.toThrow(/Unknown command/);
  });

  it('freezes a published text and keeps consents append-only and private to the account', async () => {
    // Even the table owner cannot rewrite or delete what people consented to.
    await expect(
      adminConn.pool.query(
        `UPDATE legal_document_versions SET body_json = '{}' WHERE kind = 'public_offer' AND version = 1`,
      ),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      adminConn.pool.query(`DELETE FROM legal_document_versions WHERE status = 'published'`),
    ).rejects.toThrow(/cannot be deleted/);
    await expect(
      adminConn.pool.query(
        `UPDATE legal_document_versions SET status = 'published', withdrawn_at_ms = NULL WHERE status = 'withdrawn'`,
      ),
    ).rejects.toThrow(/cannot be changed/);

    // Without an account context the runtime role sees no consent at all.
    const blind = await appConn.pool.query('SELECT count(*)::int AS n FROM legal_consents');
    expect(blind.rows[0]).toEqual({ n: 0 });

    const a = await signIn('901110002');
    const b = await signIn('901110003');
    const inContext = (accountId: string, sql: string) =>
      withPgAccountContext(appConn.pool, parseUuidV7(accountId), (_db, client) =>
        client.query(sql),
      );
    const own = await inContext(a.accountId, 'SELECT DISTINCT account_id FROM legal_consents');
    expect(own.rows).toEqual([{ account_id: a.accountId }]);
    await expect(inContext(a.accountId, `UPDATE legal_consents SET ip = 'x'`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(inContext(a.accountId, 'DELETE FROM legal_consents')).rejects.toThrow(
      /permission denied/,
    );
    // Nobody can file a consent in another account's name.
    await expect(
      inContext(
        b.accountId,
        `INSERT INTO legal_consents (id, created_at_ms, updated_at_ms, account_id, document_version_id,
                kind, version, content_hash, accepted_at_ms, locale, context, ip, user_agent)
         SELECT gen_random_uuid(), 1, 1, '${a.accountId}', id, kind, version, content_hash, 1,
                'uz-Latn', 'prompt', 'x', 'x' FROM legal_document_versions LIMIT 1`,
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
