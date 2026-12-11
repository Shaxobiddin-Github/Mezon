import type { CloudFiscalQueueStore, FiscalQueueCounts, FiscalQueueRow } from '@mezon/db-cloud';
import type { UnixMs } from '@mezon/domain';
import {
  type ReceiptLine,
  type ReceiptLineInput,
  type ReceiptResult,
  buildReceiptLines,
} from '../payments/receipt-lines.js';
import type { SettingContext, SettingsService } from '../settings/settings-service.js';
import {
  FISCAL_PROVIDERS,
  type FiscalCallContext,
  type FiscalOutcome,
  type FiscalPaymentSplit,
  type FiscalProvider,
  type FiscalReceiptRequest,
  type FiscalReceiptResult,
  type FiscalRegisterRegistry,
  type FiscalRegisterStatus,
} from './fiscal-register.js';
import {
  FISCAL_SETTINGS,
  type FiscalConfig,
  fiscalSecretKey,
  loadFiscalConfig,
} from './fiscal-settings.js';

/** The receipt as it is kept in the queue row. */
interface QueuedReceipt {
  readonly lines: readonly ReceiptLine[];
  readonly totalTiyin: number;
  readonly payment: FiscalPaymentSplit;
}

export type FiscalSkipReason =
  /** Fiscal receipts are switched off for this merchant. */
  | 'DISABLED'
  /** Switched on, but no register is chosen. */
  | 'NO_PROVIDER'
  /** Some lines lack a classifier code, a package code or a VAT rate. */
  | 'LINES_NOT_READY'
  | 'EMPTY_RECEIPT'
  /** Cash plus card does not equal the receipt total. */
  | 'PAYMENT_MISMATCH'
  /** The sale receipt a refund refers to does not exist for this merchant. */
  | 'ORIGINAL_NOT_FOUND'
  | 'REFUND_EXCEEDS_SALE';

export type FiscalEnqueueResult =
  | {
      readonly queued: true;
      readonly receiptId: string;
      /** False when the same event was already in the queue. */
      readonly created: boolean;
    }
  | {
      readonly queued: false;
      readonly reason: FiscalSkipReason;
      readonly problems?: Extract<ReceiptResult, { ok: false }>['problems'];
    };

export interface FiscalSaleInput {
  readonly organizationId: string;
  readonly regionId?: string | null;
  readonly orderId: string;
  readonly paymentTransactionId?: string | null;
  /** Defaults to one sale receipt per order. */
  readonly idempotencyKey?: string;
  readonly lines: readonly ReceiptLineInput[];
  readonly payment: FiscalPaymentSplit;
}

export interface FiscalRefundInput {
  readonly organizationId: string;
  readonly orderId: string;
  /** The queue id of the sale receipt being returned. */
  readonly originalReceiptId: string;
  /** Names this refund (an order may be refunded in parts), e.g. the return's id. */
  readonly idempotencyKey: string;
  readonly paymentTransactionId?: string | null;
  /** The lines being returned. */
  readonly lines: readonly ReceiptLineInput[];
  /** How the money goes back. */
  readonly payment: FiscalPaymentSplit;
}

export interface FiscalStatus extends FiscalConfig {
  /** This server has an adapter for the chosen provider. */
  readonly adapterRegistered: boolean;
  /** Receipts can be issued: switched on, a register chosen, an adapter and credentials exist. */
  readonly available: boolean;
  /** What the register itself says; null when it cannot be asked. */
  readonly register: FiscalRegisterStatus | null;
  readonly queue: FiscalQueueCounts;
}

export interface FiscalTickResult {
  readonly claimed: number;
  readonly done: number;
  readonly retried: number;
  readonly failed: number;
}

const isProvider = (value: string): value is FiscalProvider =>
  (FISCAL_PROVIDERS as readonly string[]).includes(value);

const validSplit = (payment: FiscalPaymentSplit, totalTiyin: number) =>
  Number.isSafeInteger(payment.cashTiyin) &&
  Number.isSafeInteger(payment.cardTiyin) &&
  payment.cashTiyin >= 0 &&
  payment.cardTiyin >= 0 &&
  payment.cashTiyin + payment.cardTiyin === totalTiyin;

/** Wait before the next try: the base delay doubled for every attempt made, up to the cap. */
export function fiscalRetryDelayMs(attempts: number, baseSec: number, maxSec: number): number {
  const doubled = baseSec * 2 ** Math.min(Math.max(attempts - 1, 0), 30);
  return Math.min(doubled, maxSec) * 1000;
}

/**
 * The slot between the platform and a fiscal register. Callers report a paid or refunded order;
 * the receipt goes into a queue and a worker (`tick`) sends it through the merchant's adapter,
 * trying again with a growing pause. With the default settings nothing is queued at all.
 */
export class FiscalService {
  constructor(
    private readonly o: {
      readonly store: CloudFiscalQueueStore;
      readonly settings: SettingsService;
      readonly registry: FiscalRegisterRegistry;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  async enqueueSale(input: FiscalSaleInput): Promise<FiscalEnqueueResult> {
    const context: SettingContext = {
      organizationId: input.organizationId,
      regionId: input.regionId ?? null,
    };
    const config = await loadFiscalConfig(this.o.settings, context);
    if (!config.enabled) return { queued: false, reason: 'DISABLED' };
    if (config.provider === 'none') return { queued: false, reason: 'NO_PROVIDER' };
    const receipt = this.buildReceipt(input.lines, input.payment);
    if (!receipt.ok) return receipt.skip;
    const { row, created } = await this.o.store.enqueue({
      organizationId: input.organizationId,
      kind: 'sale',
      orderId: input.orderId,
      paymentTransactionId: input.paymentTransactionId ?? null,
      idempotencyKey: input.idempotencyKey ?? `sale:${input.orderId}`,
      provider: config.provider,
      environment: config.environment,
      payloadJson: JSON.stringify(receipt.value),
      nowMs: this.o.clock.nowMs(),
    });
    return { queued: true, receiptId: row.id, created };
  }

  /**
   * A refund goes to the register that issued the sale, in the same environment, whatever the
   * settings say now: a receipt that exists must be returnable.
   */
  async enqueueRefund(input: FiscalRefundInput): Promise<FiscalEnqueueResult> {
    const original = await this.o.store.get(input.organizationId, input.originalReceiptId);
    if (!original || original.kind !== 'sale' || original.orderId !== input.orderId) {
      return { queued: false, reason: 'ORIGINAL_NOT_FOUND' };
    }
    const receipt = this.buildReceipt(input.lines, input.payment);
    if (!receipt.ok) return receipt.skip;
    const sale = JSON.parse(original.payloadJson) as QueuedReceipt;
    if (receipt.value.totalTiyin > sale.totalTiyin) {
      return { queued: false, reason: 'REFUND_EXCEEDS_SALE' };
    }
    const { row, created } = await this.o.store.enqueue({
      organizationId: input.organizationId,
      kind: 'refund',
      orderId: input.orderId,
      paymentTransactionId: input.paymentTransactionId ?? null,
      originalReceiptId: original.id,
      idempotencyKey: input.idempotencyKey,
      provider: original.provider,
      environment: original.environment,
      payloadJson: JSON.stringify(receipt.value),
      nowMs: this.o.clock.nowMs(),
    });
    return { queued: true, receiptId: row.id, created };
  }

  /** Sends the receipts whose time has come. To be called on a timer; safe to run in parallel. */
  async tick(): Promise<FiscalTickResult> {
    const { settings, store, clock } = this.o;
    const [batch, leaseSec] = await Promise.all([
      settings.get(FISCAL_SETTINGS.workerBatchSize),
      settings.get(FISCAL_SETTINGS.workerLeaseSec),
    ]);
    const rows = await store.claimDue(clock.nowMs(), batch, leaseSec * 1000);
    const result = { claimed: rows.length, done: 0, retried: 0, failed: 0 };
    for (const row of rows) result[await this.send(row)] += 1;
    return result;
  }

  /** Puts a receipt that ran out of attempts back in the queue (after the cause was fixed). */
  async retryFailed(organizationId: string, receiptId: string): Promise<boolean> {
    return this.o.store.requeueFailed(organizationId, receiptId, this.o.clock.nowMs());
  }

  async receiptsOfOrder(organizationId: string, orderId: string): Promise<FiscalQueueRow[]> {
    return this.o.store.listForOrder(organizationId, orderId);
  }

  async status(context: SettingContext & { organizationId: string }): Promise<FiscalStatus> {
    const { settings, registry, store } = this.o;
    const config = await loadFiscalConfig(settings, context);
    const adapter = registry.get(config.provider);
    const adapterRegistered = config.provider !== 'none' && adapter !== null;
    let register: FiscalRegisterStatus | null = null;
    if (adapter) {
      try {
        register = await adapter.status(await this.callContext(context.organizationId, config));
      } catch (err) {
        register = { state: 'unavailable', message: errorText(err) };
      }
    }
    return {
      ...config,
      adapterRegistered,
      available: config.enabled && adapterRegistered && config.hasCredentials,
      register,
      queue: await store.counts(context.organizationId),
    };
  }

  private buildReceipt(
    lines: readonly ReceiptLineInput[],
    payment: FiscalPaymentSplit,
  ):
    | { ok: true; value: QueuedReceipt }
    | { ok: false; skip: Extract<FiscalEnqueueResult, { queued: false }> } {
    const built = buildReceiptLines(lines);
    if (!built.ok) {
      return {
        ok: false,
        skip: { queued: false, reason: 'LINES_NOT_READY', problems: built.problems },
      };
    }
    if (built.lines.length === 0 || built.totalTiyin <= 0) {
      return { ok: false, skip: { queued: false, reason: 'EMPTY_RECEIPT' } };
    }
    if (!validSplit(payment, built.totalTiyin)) {
      return { ok: false, skip: { queued: false, reason: 'PAYMENT_MISMATCH' } };
    }
    return {
      ok: true,
      value: {
        lines: built.lines,
        totalTiyin: built.totalTiyin,
        payment: { cashTiyin: payment.cashTiyin, cardTiyin: payment.cardTiyin },
      },
    };
  }

  private async callContext(
    organizationId: string,
    at: Pick<FiscalConfig, 'provider' | 'environment'>,
  ): Promise<FiscalCallContext> {
    return {
      organizationId,
      environment: at.environment,
      credentials:
        at.provider === 'none'
          ? null
          : await this.o.settings.getSecret(fiscalSecretKey(at.provider, at.environment), {
              organizationId,
            }),
    };
  }

  private async send(row: FiscalQueueRow): Promise<'done' | 'retried' | 'failed'> {
    const { store, clock } = this.o;
    let outcome: FiscalOutcome;
    try {
      const waiting = await this.attempt(row);
      if (waiting === 'WAIT_FOR_SALE') {
        // The register was not asked, so the attempt is given back.
        const base = await this.o.settings.get(FISCAL_SETTINGS.retryBaseDelaySec);
        const nowMs = clock.nowMs();
        await store.markRetry({
          id: row.id,
          nextAttemptAtMs: nowMs + BigInt(base * 1000),
          code: 'ORIGINAL_PENDING',
          message: 'The sale receipt has not been issued yet',
          nowMs,
          countAttempt: false,
        });
        return 'retried';
      }
      outcome = waiting;
    } catch (err) {
      outcome = { ok: false, retryable: true, code: 'ADAPTER_ERROR', message: errorText(err) };
    }
    const nowMs = clock.nowMs();
    if (outcome.ok) {
      await store.markDone(row.id, JSON.stringify(outcome.receipt), nowMs);
      return 'done';
    }
    const [maxAttempts, baseSec, maxSec] = await Promise.all([
      this.o.settings.get(FISCAL_SETTINGS.retryMaxAttempts),
      this.o.settings.get(FISCAL_SETTINGS.retryBaseDelaySec),
      this.o.settings.get(FISCAL_SETTINGS.retryMaxDelaySec),
    ]);
    if (!outcome.retryable || row.attempts >= maxAttempts) {
      await store.markFailed(row.id, outcome.code, outcome.message, nowMs);
      return 'failed';
    }
    await store.markRetry({
      id: row.id,
      nextAttemptAtMs: nowMs + BigInt(fiscalRetryDelayMs(row.attempts, baseSec, maxSec)),
      code: outcome.code,
      message: outcome.message,
      nowMs,
    });
    return 'retried';
  }

  private async attempt(row: FiscalQueueRow): Promise<FiscalOutcome | 'WAIT_FOR_SALE'> {
    if (!isProvider(row.provider) || row.provider === 'none') {
      return fail('UNKNOWN_PROVIDER', `No such fiscal provider: ${row.provider}`, false);
    }
    // Both can be fixed without touching the row (an adapter is deployed, keys are entered).
    const adapter = this.o.registry.get(row.provider);
    if (!adapter) return fail('ADAPTER_MISSING', `No adapter for ${row.provider} on this server`);
    const context = await this.callContext(row.organizationId, {
      provider: row.provider,
      environment: row.environment,
    });
    if (context.credentials === null || context.credentials === '') {
      return fail('CREDENTIALS_MISSING', 'The merchant has no credentials for this register');
    }
    const queued = JSON.parse(row.payloadJson) as QueuedReceipt;
    const request: FiscalReceiptRequest = { receiptId: row.id, orderId: row.orderId, ...queued };
    if (row.kind === 'sale') return adapter.issueReceipt(request, context);

    const original = row.originalReceiptId
      ? await this.o.store.get(row.organizationId, row.originalReceiptId)
      : null;
    if (!original || original.state === 'failed') {
      return fail('ORIGINAL_NOT_ISSUED', 'The sale receipt was never issued', false);
    }
    if (original.state === 'pending' || original.resultJson === null) return 'WAIT_FOR_SALE';
    return adapter.refundReceipt(
      {
        ...request,
        original: {
          ...(JSON.parse(original.resultJson) as FiscalReceiptResult),
          receiptId: original.id,
        },
      },
      context,
    );
  }
}

const fail = (code: string, message: string, retryable = true): FiscalOutcome => ({
  ok: false,
  retryable,
  code,
  message,
});

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
