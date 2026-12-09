import { timingSafeEqual } from 'node:crypto';
import type {
  CloudPaymentStore,
  PayableOrderRow,
  PaymentEnvironmentKey,
  PaymentTransactionRow,
  PaymentTx,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { z } from 'zod';
import { defineSetting } from '../settings/registry.js';
import type { SettingsService } from '../settings/settings-service.js';
import { PAYMENT_SETTINGS, paymentSecretKey } from './payment-settings.js';

/**
 * Payme "Merchant API": Payme calls the merchant's billing with JSON-RPC over HTTPS and Basic
 * authentication, and this module answers for one merchant. Written against the official
 * documentation (developer.help.paycom.uz, read in December 2026): methods, states, reasons,
 * error codes and the 12-hour timeout come from there.
 */

/** A created transaction that is not paid within this time is cancelled (reason 4). */
export const PAYME_TIMEOUT_MS = 43_200_000n;

export const PAYME_ERRORS = {
  notPost: -32300,
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  unauthorized: -32504,
  system: -32400,
  wrongAmount: -31001,
  transactionNotFound: -31003,
  cannotCancel: -31007,
  cannotPerform: -31008,
  /** The range -31050..-31099 is for the `account` the customer entered. */
  orderNotFound: -31050,
  orderNotPayable: -31051,
  orderBusy: -31099,
} as const;

export const PAYME_REASON = { timeout: 4, refund: 5 } as const;

export const PAYME_SETTINGS = {
  /**
   * Addresses Payme sends requests from (the list in its documentation). Checked for the live
   * environment only; an empty list switches the check off.
   */
  allowedIps: defineSetting({
    key: 'payments.payme.allowed_ips',
    group: "Onlayn to'lov",
    title: "Payme: so'rov keladigan IP manzillar (bo'sh = tekshirilmaydi)",
    schema: z.array(z.string().min(3).max(45)).max(100),
    defaultValue: Array.from({ length: 15 }, (_, i) => `185.234.113.${String(i + 1)}`),
    scopes: [],
  }),
} as const;

const CredentialsSchema = z.object({
  merchantId: z.string().min(1),
  key: z.string().min(1),
  /** The login Payme's specialist names; "Paycom" unless told otherwise. */
  login: z.string().min(1).default('Paycom'),
});
export type PaymeCredentials = z.infer<typeof CredentialsSchema>;

export function parsePaymeCredentials(secret: string | null): PaymeCredentials | null {
  if (!secret) return null;
  try {
    const parsed = CredentialsSchema.safeParse(JSON.parse(secret));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

type Localized = { readonly ru: string; readonly uz: string; readonly en: string };

export class PaymeError extends Error {
  constructor(
    readonly code: number,
    readonly localized: Localized,
    readonly data?: string,
  ) {
    super(localized.en);
    this.name = 'PaymeError';
  }
}

const fail = (code: number, ru: string, uz: string, en: string, data?: string) =>
  new PaymeError(code, { ru, uz, en }, data);

const errors = {
  unauthorized: () =>
    fail(PAYME_ERRORS.unauthorized, 'Недостаточно привилегий', "Ruxsat yo'q", 'Not authorized'),
  invalidRequest: () =>
    fail(PAYME_ERRORS.invalidRequest, 'Неверный запрос', "Noto'g'ri so'rov", 'Invalid request'),
  methodNotFound: (method: string) =>
    fail(
      PAYME_ERRORS.methodNotFound,
      'Метод не найден',
      'Usul topilmadi',
      'Method not found',
      method,
    ),
  wrongAmount: () =>
    fail(PAYME_ERRORS.wrongAmount, 'Неверная сумма', "Summa noto'g'ri", 'Wrong amount'),
  orderNotFound: () =>
    fail(
      PAYME_ERRORS.orderNotFound,
      'Заказ не найден',
      'Buyurtma topilmadi',
      'Order not found',
      'order_id',
    ),
  orderNotPayable: () =>
    fail(
      PAYME_ERRORS.orderNotPayable,
      'Заказ нельзя оплатить',
      "Buyurtmani to'lab bo'lmaydi",
      'The order cannot be paid',
      'order_id',
    ),
  orderBusy: () =>
    fail(
      PAYME_ERRORS.orderBusy,
      'Заказ уже оплачивается',
      "Buyurtma uchun to'lov boshlangan",
      'The order is already being paid',
      'order_id',
    ),
  transactionNotFound: () =>
    fail(
      PAYME_ERRORS.transactionNotFound,
      'Транзакция не найдена',
      'Tranzaksiya topilmadi',
      'Transaction not found',
    ),
  cannotPerform: () =>
    fail(
      PAYME_ERRORS.cannotPerform,
      'Невозможно выполнить операцию',
      "Amalni bajarib bo'lmaydi",
      'Cannot perform the operation',
    ),
  cannotCancel: () =>
    fail(
      PAYME_ERRORS.cannotCancel,
      'Заказ выполнен, отменить нельзя',
      "Buyurtma bajarilgan, bekor qilib bo'lmaydi",
      'The order is completed and cannot be cancelled',
    ),
};

const Amount = z.number().int().positive();
const Account = z.object({ order_id: z.string() });
const PaymeId = z.string().min(1).max(64);
const Params = {
  CheckPerformTransaction: z.object({ amount: Amount, account: Account }),
  CreateTransaction: z.object({
    id: PaymeId,
    time: z.number().int().positive(),
    amount: Amount,
    account: Account,
  }),
  PerformTransaction: z.object({ id: PaymeId }),
  CancelTransaction: z.object({ id: PaymeId, reason: z.number().int() }),
  CheckTransaction: z.object({ id: PaymeId }),
  GetStatement: z.object({
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
  }),
} as const;
type Method = keyof typeof Params;

/** Statuses in which the goods are already with the customer: money is not handed back by API. */
const COMPLETED = new Set(['delivered', 'closed']);
/** Statuses in which paying makes no sense any more. */
const NOT_PAYABLE = new Set(['cancelled', 'returned', 'closed']);

const ms = (v: bigint | null) => (v === null ? 0 : Number(v));

function view(t: PaymentTransactionRow) {
  return {
    create_time: Number(t.createdAtMs),
    perform_time: ms(t.performedAtMs),
    cancel_time: ms(t.cancelledAtMs),
    transaction: t.id,
    state: t.state,
    reason: t.reason,
  };
}

function checkOrder(order: PayableOrderRow | null, amount: number): PayableOrderRow {
  if (!order) throw errors.orderNotFound();
  if (order.paymentMethod !== 'payme' || NOT_PAYABLE.has(order.status))
    throw errors.orderNotPayable();
  if (order.payableTiyin !== BigInt(amount)) throw errors.wrongAmount();
  return order;
}

export class PaymeMerchantApi {
  constructor(
    private readonly o: {
      readonly store: CloudPaymentStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  /** Which environment this merchant is in and its credentials there; null when not set up. */
  private async account(
    organizationId: string,
  ): Promise<{ environment: PaymentEnvironmentKey; credentials: PaymeCredentials } | null> {
    const context = { organizationId };
    const [enabled, environment] = await Promise.all([
      this.o.settings.get(PAYMENT_SETTINGS.payme.enabled, context),
      this.o.settings.get(PAYMENT_SETTINGS.payme.environment, context),
    ]);
    if (!enabled) return null;
    const credentials = parsePaymeCredentials(
      await this.o.settings.getSecret(paymentSecretKey('payme', environment), context),
    );
    return credentials ? { environment, credentials } : null;
  }

  /**
   * Answers one call. Never throws for a protocol-level problem: the answer is always a
   * JSON-RPC object, and the HTTP status is always 200, as Payme requires.
   */
  async handle(request: {
    readonly organizationId: string;
    readonly authorization: string | undefined;
    readonly ip: string;
    readonly body: unknown;
  }): Promise<Record<string, unknown>> {
    const body = request.body as { id?: unknown; method?: unknown; params?: unknown } | null;
    const id = typeof body?.id === 'number' || typeof body?.id === 'string' ? body.id : null;
    try {
      const account = await this.authorize(request);
      if (
        typeof body?.method !== 'string' ||
        typeof body.params !== 'object' ||
        body.params === null
      ) {
        throw errors.invalidRequest();
      }
      if (!(body.method in Params)) throw errors.methodNotFound(body.method);
      const method = body.method as Method;
      const parsed = Params[method].safeParse(body.params);
      if (!parsed.success) throw errors.invalidRequest();
      const result = await this.run(
        request.organizationId as UuidV7,
        account.environment,
        method,
        parsed.data,
      );
      return { result, id };
    } catch (err) {
      if (err instanceof PaymeError) {
        return {
          error: {
            code: err.code,
            message: err.localized,
            ...(err.data ? { data: err.data } : {}),
          },
          id,
        };
      }
      // Never leak what went wrong inside; Payme only needs to know it may retry.
      return {
        error: {
          code: PAYME_ERRORS.system,
          message: { ru: 'Системная ошибка', uz: 'Tizim xatosi', en: 'System error' },
        },
        id,
      };
    }
  }

  private async authorize(request: {
    readonly organizationId: string;
    readonly authorization: string | undefined;
    readonly ip: string;
  }) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        request.organizationId,
      )
    ) {
      throw errors.unauthorized();
    }
    const account = await this.account(request.organizationId);
    const expected = account
      ? Buffer.from(`${account.credentials.login}:${account.credentials.key}`).toString('base64')
      : null;
    const given = /^Basic (.+)$/.exec(request.authorization ?? '')?.[1] ?? '';
    const a = Buffer.from(given);
    const b = Buffer.from(expected ?? '');
    // Compare even when nothing is set up, so the answer takes the same time either way.
    const same = a.length === b.length && timingSafeEqual(a, b);
    if (!account || !expected || !same) throw errors.unauthorized();
    if (account.environment === 'live') {
      const allowed = await this.o.settings.get(PAYME_SETTINGS.allowedIps);
      if (allowed.length > 0 && !allowed.includes(request.ip)) throw errors.unauthorized();
    }
    return account;
  }

  private async run(
    organizationId: UuidV7,
    environment: PaymentEnvironmentKey,
    method: Method,
    params: unknown,
  ): Promise<Record<string, unknown>> {
    const nowMs = this.o.clock.nowMs();
    const scope = { organizationId, provider: 'payme' as const, environment, nowMs };

    if (method === 'GetStatement') {
      const p = params as z.infer<typeof Params.GetStatement>;
      const rows = await this.o.store.listByProviderTime({
        organizationId,
        provider: 'payme',
        environment,
        fromMs: BigInt(p.from),
        toMs: BigInt(p.to),
      });
      return {
        transactions: rows.map((t) => ({
          id: t.providerTransactionId,
          time: Number(t.providerTimeMs),
          amount: Number(t.amountTiyin),
          account: { order_id: t.orderId },
          ...view(t),
        })),
      };
    }

    const outcome = await this.o.store.transact(
      scope,
      async (tx): Promise<Record<string, unknown> | KeepAndFail> => {
        const expired = (t: PaymentTransactionRow) =>
          BigInt(nowMs) - t.providerTimeMs > PAYME_TIMEOUT_MS;
        const mustFind = async (id: string) => {
          const t = await tx.findByProviderId(id);
          if (!t) throw errors.transactionNotFound();
          return t;
        };
        switch (method) {
          case 'CheckPerformTransaction': {
            const p = params as z.infer<typeof Params.CheckPerformTransaction>;
            checkOrder(await tx.findOrder(p.account.order_id), p.amount);
            if (await tx.findLiveForOrder(p.account.order_id)) throw errors.orderBusy();
            return { allow: true };
          }
          case 'CreateTransaction': {
            const p = params as z.infer<typeof Params.CreateTransaction>;
            return this.create(tx, p, nowMs, expired);
          }
          case 'PerformTransaction': {
            const p = params as z.infer<typeof Params.PerformTransaction>;
            const t = await mustFind(p.id);
            if (t.state === 2) return pick(view(t), ['transaction', 'perform_time', 'state']);
            if (t.state !== 1) throw errors.cannotPerform();
            if (expired(t)) {
              await tx.markCancelled(t.id, -1, PAYME_REASON.timeout);
              // The cancellation has to stay, so the refusal is returned, not thrown.
              return new KeepAndFail(errors.cannotPerform());
            }
            const done = await tx.markPerformed(t.id);
            return pick(view(done), ['transaction', 'perform_time', 'state']);
          }
          case 'CancelTransaction': {
            const p = params as z.infer<typeof Params.CancelTransaction>;
            const t = await mustFind(p.id);
            if (t.state === 1) {
              const done = await tx.markCancelled(t.id, -1, p.reason);
              return pick(view(done), ['transaction', 'cancel_time', 'state']);
            }
            if (t.state === 2) {
              const order = await tx.findOrder(t.orderId);
              if (order && COMPLETED.has(order.status)) throw errors.cannotCancel();
              const done = await tx.markCancelled(t.id, -2, p.reason);
              return pick(view(done), ['transaction', 'cancel_time', 'state']);
            }
            return pick(view(t), ['transaction', 'cancel_time', 'state']);
          }
          case 'CheckTransaction': {
            const p = params as z.infer<typeof Params.CheckTransaction>;
            return view(await mustFind(p.id));
          }
        }
      },
    );
    if (outcome instanceof KeepAndFail) throw outcome.error;
    return outcome;
  }

  private async create(
    tx: PaymentTx,
    p: z.infer<typeof Params.CreateTransaction>,
    nowMs: UnixMs,
    expired: (t: PaymentTransactionRow) => boolean,
  ): Promise<Record<string, unknown> | KeepAndFail> {
    const result = (t: PaymentTransactionRow) =>
      pick(view(t), ['create_time', 'transaction', 'state']);
    const existing = await tx.findByProviderId(p.id);
    if (existing) {
      // A repeated call must get the first answer; a cancelled or paid one cannot be created again.
      if (existing.state !== 1) throw errors.cannotPerform();
      if (expired(existing)) {
        await tx.markCancelled(existing.id, -1, PAYME_REASON.timeout);
        return new KeepAndFail(errors.cannotPerform());
      }
      return result(existing);
    }
    const order = checkOrder(await tx.findOrder(p.account.order_id), p.amount);
    if (await tx.findLiveForOrder(order.id)) throw errors.orderBusy();
    if (BigInt(nowMs) - BigInt(p.time) > PAYME_TIMEOUT_MS) throw errors.cannotPerform();
    const created = await tx.insert({
      providerTransactionId: p.id,
      orderId: order.id,
      amountTiyin: BigInt(p.amount),
      providerTimeMs: unixMsFromBigInt(BigInt(p.time)),
    });
    if (!created) throw errors.orderBusy();
    return result(created);
  }
}

/** A refusal returned (not thrown) from a transaction, so that what it wrote is committed. */
class KeepAndFail {
  constructor(readonly error: PaymeError) {}
}

function pick<T extends Record<string, unknown>>(from: T, keys: readonly (keyof T)[]) {
  return Object.fromEntries(keys.map((k) => [k, from[k]]));
}

/** Where a customer is sent to pay: the address of Payme's own page with the order in it. */
export function paymeCheckoutUrl(p: {
  readonly environment: PaymentEnvironmentKey;
  readonly merchantId: string;
  readonly orderId: string;
  readonly amountTiyin: bigint;
  readonly language?: 'ru' | 'uz' | 'en';
  readonly returnUrl?: string;
}): string {
  const base = p.environment === 'live' ? 'https://checkout.paycom.uz' : 'https://test.paycom.uz';
  const parts = [`m=${p.merchantId}`, `ac.order_id=${p.orderId}`, `a=${String(p.amountTiyin)}`];
  if (p.language) parts.push(`l=${p.language}`);
  if (p.returnUrl) parts.push(`c=${p.returnUrl}`);
  return `${base}/${Buffer.from(parts.join(';')).toString('base64')}`;
}
