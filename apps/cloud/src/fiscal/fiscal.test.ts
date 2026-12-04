import {
  CloudFiscalQueueStore,
  CloudSettingsStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import type { ReceiptLineInput } from '../payments/receipt-lines.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SecretBox } from '../settings/secret-box.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  type FiscalCallContext,
  type FiscalOutcome,
  type FiscalReceiptRequest,
  type FiscalRefundRequest,
  type FiscalRegister,
  FiscalRegisterRegistry,
  NullFiscalRegister,
} from './fiscal-register.js';
import { FiscalService, fiscalRetryDelayMs } from './fiscal-service.js';
import { FISCAL_SETTINGS, fiscalSecretKey } from './fiscal-settings.js';

const describePg = shouldRunPgTests() ? describe : describe.skip;

describe('@mezon/cloud - fiscal register slot', () => {
  it('the default register issues nothing and says so', async () => {
    const none = new NullFiscalRegister();
    expect(await none.status()).toEqual({ state: 'not_configured', message: null });
    expect(await none.issueReceipt()).toMatchObject({
      ok: false,
      retryable: false,
      code: 'NO_PROVIDER',
    });
    expect(await none.refundReceipt()).toMatchObject({ ok: false, code: 'NO_PROVIDER' });
  });

  it('has only the empty register until an adapter is added', () => {
    const registry = new FiscalRegisterRegistry();
    expect(registry.get('none')?.provider).toBe('none');
    expect(registry.get('regos')).toBeNull();
    expect(registry.has('multikassa')).toBe(false);
  });

  it('doubles the pause between tries up to the cap', () => {
    expect(fiscalRetryDelayMs(1, 30, 3600)).toBe(30_000);
    expect(fiscalRetryDelayMs(2, 30, 3600)).toBe(60_000);
    expect(fiscalRetryDelayMs(4, 30, 3600)).toBe(240_000);
    expect(fiscalRetryDelayMs(20, 30, 3600)).toBe(3_600_000);
  });
});

/** A stand-in for a provider adapter: answers what the test tells it to for each order. */
class FakeRegister implements FiscalRegister {
  readonly provider = 'regos' as const;
  readonly calls: {
    kind: 'sale' | 'refund';
    request: FiscalReceiptRequest | FiscalRefundRequest;
    context: FiscalCallContext;
  }[] = [];
  readonly answers = new Map<string, () => FiscalOutcome>();

  private answer(kind: 'sale' | 'refund', request: FiscalReceiptRequest, ctx: FiscalCallContext) {
    this.calls.push({ kind, request, context: ctx });
    const scripted = this.answers.get(request.orderId);
    if (scripted) return scripted();
    return {
      ok: true as const,
      receipt: {
        providerReceiptId: `p-${request.receiptId}`,
        fiscalSign: '123456789012',
        receiptNumber: '42',
        terminalId: 'VK000000000001',
        qrUrl: null,
        issuedAtMs: 1,
      },
    };
  }

  issueReceipt(request: FiscalReceiptRequest, ctx: FiscalCallContext): Promise<FiscalOutcome> {
    return Promise.resolve().then(() => this.answer('sale', request, ctx));
  }

  refundReceipt(request: FiscalRefundRequest, ctx: FiscalCallContext): Promise<FiscalOutcome> {
    return Promise.resolve().then(() => this.answer('refund', request, ctx));
  }

  status() {
    return Promise.resolve({ state: 'ready' as const, message: null });
  }
}

describePg('@mezon/cloud - fiscal receipt queue', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let settings: SettingsService;
  let store: CloudFiscalQueueStore;
  let fiscal: FiscalService;
  let bare: FiscalService;
  const register = new FakeRegister();
  const idGen = new DeterministicUuidV7Generator();
  let now = 1_796_000_000_000n;
  const clock = { nowMs: (): UnixMs => unixMsFromBigInt(now) };
  const ORG = '01940000-0000-7000-8000-00000000aaaa';
  const OTHER = '01940000-0000-7000-8000-00000000bbbb';
  const order = (n: number) => `01940000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
  const org = { kind: 'organization', id: ORG } as const;
  const platform = { kind: 'platform', id: null } as const;
  const actor = { id: 'test', name: 'Test' };
  const SECRET = '{"token":"sandbox-register-token"}';
  const ready = { mxik: '10202001001000000', packageCode: '1500001', vatRateBp: 1200 };
  const line: ReceiptLineInput = {
    title: 'Non',
    unitPriceTiyin: 400_000,
    quantityMilli: 2000,
    ...ready,
  };
  const lines = [line];
  const paid = { cashTiyin: 0, cardTiyin: 800_000 };
  const sale = (n: number) =>
    fiscal.enqueueSale({ organizationId: ORG, orderId: order(n), lines, payment: paid });
  const queuedId = (result: Awaited<ReturnType<typeof sale>>) => {
    if (!result.queued) throw new Error(`not queued: ${result.reason}`);
    return result.receiptId;
  };
  const row = async (id: string) => {
    const found = await store.get(ORG, id);
    if (!found) throw new Error('row missing');
    return found;
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-fiscal-app-password-123456789';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    settings = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock,
      secretBox: new SecretBox('test-settings-secret-key-0123456789abcdef'),
      cacheTtlMs: 0,
    });
    store = new CloudFiscalQueueStore(appConn.pool, () => idGen.nextId());
    fiscal = new FiscalService({
      store,
      settings,
      registry: new FiscalRegisterRegistry([register]),
      clock,
    });
    bare = new FiscalService({ store, settings, registry: new FiscalRegisterRegistry(), clock });
  }, 60_000);

  afterAll(async () => {
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('queues nothing until receipts are switched on and a register is chosen', async () => {
    expect(await sale(1)).toEqual({ queued: false, reason: 'DISABLED' });
    await settings.set({ key: FISCAL_SETTINGS.enabled.key, scope: org, value: true, actor });
    expect(await sale(1)).toEqual({ queued: false, reason: 'NO_PROVIDER' });
    expect(await fiscal.status({ organizationId: ORG })).toMatchObject({
      enabled: true,
      provider: 'none',
      available: false,
      register: { state: 'not_configured' },
      queue: { pending: 0, failed: 0, done: 0 },
    });
    await settings.set({ key: FISCAL_SETTINGS.provider.key, scope: org, value: 'regos', actor });
    // Another merchant is untouched.
    expect(
      await fiscal.enqueueSale({ organizationId: OTHER, orderId: order(1), lines, payment: paid }),
    ).toEqual({ queued: false, reason: 'DISABLED' });
  });

  it('refuses a receipt that is not ready or does not add up', async () => {
    expect(
      await fiscal.enqueueSale({
        organizationId: ORG,
        orderId: order(1),
        lines: [{ ...line, mxik: null }],
        payment: paid,
      }),
    ).toMatchObject({ queued: false, reason: 'LINES_NOT_READY' });
    expect(
      await fiscal.enqueueSale({
        organizationId: ORG,
        orderId: order(1),
        lines,
        payment: { cashTiyin: 100, cardTiyin: 800_000 },
      }),
    ).toEqual({ queued: false, reason: 'PAYMENT_MISMATCH' });
    expect(
      await fiscal.enqueueSale({
        organizationId: ORG,
        orderId: order(1),
        lines: [],
        payment: paid,
      }),
    ).toEqual({ queued: false, reason: 'EMPTY_RECEIPT' });
  });

  it('queues one receipt per event and keeps it while the register is not ready', async () => {
    const first = await sale(1);
    expect(first).toMatchObject({ queued: true, created: true });
    const again = await sale(1);
    expect(again).toEqual({ ...first, created: false });
    const id = queuedId(first);

    // No adapter on this server.
    expect(await bare.tick()).toMatchObject({ claimed: 1, retried: 1 });
    expect(await row(id)).toMatchObject({
      state: 'pending',
      attempts: 1,
      lastErrorCode: 'ADAPTER_MISSING',
      nextAttemptAtMs: now + 30_000n,
    });
    // Not due yet.
    expect(await fiscal.tick()).toMatchObject({ claimed: 0 });

    // An adapter, but the merchant has entered no keys.
    now += 30_000n;
    expect(await fiscal.tick()).toMatchObject({ claimed: 1, retried: 1 });
    expect(await row(id)).toMatchObject({
      attempts: 2,
      lastErrorCode: 'CREDENTIALS_MISSING',
      nextAttemptAtMs: now + 60_000n,
    });
    expect(register.calls).toHaveLength(0);
    expect(await fiscal.status({ organizationId: ORG })).toMatchObject({
      adapterRegistered: true,
      hasCredentials: false,
      available: false,
    });
  });

  it('sends the receipt with the keys of the merchant and keeps the answer', async () => {
    await settings.setSecret({
      key: fiscalSecretKey('regos', 'sandbox'),
      scope: org,
      value: SECRET,
      actor,
    });
    const [pending] = await fiscal.receiptsOfOrder(ORG, order(1));
    if (!pending) throw new Error('row missing');
    register.answers.set(order(1), () => ({
      ok: false,
      retryable: true,
      code: 'PROVIDER_DOWN',
      message: 'timeout',
    }));
    now += 60_000n;
    expect(await fiscal.tick()).toMatchObject({ claimed: 1, retried: 1 });
    expect(await row(pending.id)).toMatchObject({
      attempts: 3,
      lastErrorCode: 'PROVIDER_DOWN',
      nextAttemptAtMs: now + 120_000n,
    });

    register.answers.delete(order(1));
    now += 120_000n;
    expect(await fiscal.tick()).toEqual({ claimed: 1, done: 1, retried: 0, failed: 0 });
    const done = await row(pending.id);
    expect(done).toMatchObject({ state: 'done', lastErrorCode: null, doneAtMs: now });
    expect(JSON.parse(done.resultJson ?? '{}')).toMatchObject({ fiscalSign: '123456789012' });
    const call = register.calls.at(-1);
    expect(call?.context).toEqual({
      organizationId: ORG,
      environment: 'sandbox',
      credentials: SECRET,
    });
    expect(call?.request).toMatchObject({
      receiptId: pending.id,
      orderId: order(1),
      totalTiyin: 800_000,
      payment: paid,
      lines: [{ title: 'Non', totalTiyin: 800_000, vatTiyin: 85_714, mxik: ready.mxik }],
    });
    // Done is final.
    expect(await fiscal.tick()).toMatchObject({ claimed: 0 });

    const status = await fiscal.status({ organizationId: ORG });
    expect(status).toMatchObject({
      available: true,
      register: { state: 'ready' },
      queue: { pending: 0, done: 1 },
    });
    expect(JSON.stringify(status)).not.toContain('sandbox-register-token');
  });

  it('returns a receipt through the register that issued it', async () => {
    const [issued] = await fiscal.receiptsOfOrder(ORG, order(1));
    if (!issued) throw new Error('row missing');
    const refund = {
      organizationId: ORG,
      orderId: order(1),
      originalReceiptId: issued.id,
      idempotencyKey: 'refund:r1',
      lines: [{ ...line, quantityMilli: 1000 }],
      payment: { cashTiyin: 0, cardTiyin: 400_000 },
    };
    // Another merchant cannot return it, and no more than was sold can be returned.
    expect(await fiscal.enqueueRefund({ ...refund, organizationId: OTHER })).toEqual({
      queued: false,
      reason: 'ORIGINAL_NOT_FOUND',
    });
    expect(
      await fiscal.enqueueRefund({
        ...refund,
        lines: [{ ...line, quantityMilli: 3000 }],
        payment: { cashTiyin: 0, cardTiyin: 1_200_000 },
      }),
    ).toEqual({ queued: false, reason: 'REFUND_EXCEEDS_SALE' });

    // Switching the register off does not stop a refund of an issued receipt.
    await settings.set({ key: FISCAL_SETTINGS.enabled.key, scope: org, value: false, actor });
    const queued = await fiscal.enqueueRefund(refund);
    expect(queued).toMatchObject({ queued: true, created: true });
    expect(await fiscal.tick()).toMatchObject({ claimed: 1, done: 1 });
    const call = register.calls.at(-1);
    expect(call?.kind).toBe('refund');
    expect(call?.request).toMatchObject({
      totalTiyin: 400_000,
      original: { receiptId: issued.id, fiscalSign: '123456789012' },
    });
    await settings.set({ key: FISCAL_SETTINGS.enabled.key, scope: org, value: true, actor });
  });

  it('holds a refund until its sale receipt is issued', async () => {
    register.answers.set(order(2), () => ({
      ok: false,
      retryable: true,
      code: 'PROVIDER_DOWN',
      message: 'timeout',
    }));
    const saleId = queuedId(await sale(2));
    const refund = await fiscal.enqueueRefund({
      organizationId: ORG,
      orderId: order(2),
      originalReceiptId: saleId,
      idempotencyKey: 'refund:r2',
      lines,
      payment: paid,
    });
    const refundId = queuedId(refund);
    const before = register.calls.length;
    await fiscal.tick();
    expect(await row(saleId)).toMatchObject({ attempts: 1, lastErrorCode: 'PROVIDER_DOWN' });
    // The register was not asked about the refund, and the attempt was given back.
    expect(await row(refundId)).toMatchObject({
      state: 'pending',
      attempts: 0,
      lastErrorCode: 'ORIGINAL_PENDING',
    });
    expect(register.calls.length).toBe(before + 1);

    register.answers.delete(order(2));
    now += 30_000n;
    await fiscal.tick();
    now += 30_000n;
    await fiscal.tick();
    expect(await row(saleId)).toMatchObject({ state: 'done' });
    expect(await row(refundId)).toMatchObject({ state: 'done' });
  });

  it('stops after the allowed attempts and lets a person put the receipt back', async () => {
    await settings.set({
      key: FISCAL_SETTINGS.retryMaxAttempts.key,
      scope: platform,
      value: 2,
      actor,
    });
    register.answers.set(order(3), () => {
      throw new Error('socket hang up');
    });
    const id = queuedId(await sale(3));
    expect(await fiscal.tick()).toMatchObject({ claimed: 1, retried: 1 });
    expect(await row(id)).toMatchObject({ attempts: 1, lastErrorCode: 'ADAPTER_ERROR' });
    now += 30_000n;
    expect(await fiscal.tick()).toMatchObject({ claimed: 1, failed: 1 });
    expect(await row(id)).toMatchObject({
      state: 'failed',
      attempts: 2,
      lastErrorMessage: 'socket hang up',
    });
    now += 3_600_000n;
    expect(await fiscal.tick()).toMatchObject({ claimed: 0 });
    expect((await fiscal.status({ organizationId: ORG })).queue).toMatchObject({ failed: 1 });

    expect(await fiscal.retryFailed(OTHER, id)).toBe(false);
    register.answers.delete(order(3));
    expect(await fiscal.retryFailed(ORG, id)).toBe(true);
    expect(await fiscal.tick()).toMatchObject({ claimed: 1, done: 1 });
    expect(await row(id)).toMatchObject({ state: 'done', attempts: 1 });
  });

  it('does not retry what the register refuses for good', async () => {
    register.answers.set(order(4), () => ({
      ok: false,
      retryable: false,
      code: 'MXIK_REJECTED',
      message: 'unknown classifier code',
    }));
    const id = queuedId(await sale(4));
    expect(await fiscal.tick()).toMatchObject({ claimed: 1, failed: 1 });
    expect(await row(id)).toMatchObject({ state: 'failed', lastErrorCode: 'MXIK_REJECTED' });
  });

  it('gives a receipt to one worker at a time and frees it when the worker dies', async () => {
    const id = queuedId(await sale(5));
    const first = await store.claimDue(clock.nowMs(), 10, 120_000);
    expect(first.map((r) => r.id)).toEqual([id]);
    expect(await store.claimDue(clock.nowMs(), 10, 120_000)).toEqual([]);
    now += 120_000n;
    const second = await store.claimDue(clock.nowMs(), 10, 120_000);
    expect(second.map((r) => r.id)).toEqual([id]);
    expect(second[0]?.attempts).toBe(2);
  });

  it('the runtime role cannot delete a receipt', async () => {
    await expect(appConn.pool.query('DELETE FROM fiscal_receipt_queue')).rejects.toThrow(
      /permission denied/,
    );
  });
});
