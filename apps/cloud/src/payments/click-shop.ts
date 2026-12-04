import { createHash, timingSafeEqual } from 'node:crypto';
import type { CloudPaymentStore, PaymentEnvironmentKey } from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { z } from 'zod';
import type { SettingsService } from '../settings/settings-service.js';
import { PAYMENT_SETTINGS, paymentSecretKey } from './payment-settings.js';

/**
 * Click "SHOP API": Click calls the merchant's billing twice for a payment, Prepare (action 0)
 * and Complete (action 1), as a form post signed with MD5 over the fields and the merchant's
 * secret key. Written against the official documentation (docs.click.uz, read in December
 * 2026): fields, the two signature formulas and the error codes come from there.
 */

export const CLICK_ERRORS = {
  success: 0,
  signCheckFailed: -1,
  incorrectAmount: -2,
  actionNotFound: -3,
  alreadyPaid: -4,
  orderNotFound: -5,
  transactionNotFound: -6,
  failedToUpdate: -7,
  badRequest: -8,
  transactionCancelled: -9,
} as const;

const NOTES: Readonly<Record<number, string>> = {
  [0]: 'Success',
  [-1]: 'SIGN CHECK FAILED!',
  [-2]: 'Incorrect parameter amount',
  [-3]: 'Action not found',
  [-4]: 'Already paid',
  [-5]: 'User does not exist',
  [-6]: 'Transaction does not exist',
  [-7]: 'Failed to update user',
  [-8]: 'Error in request from click',
  [-9]: 'Transaction cancelled',
};

/** Our own reason codes for a cancelled Click transaction (Click itself has none). */
export const CLICK_REASON = { reportedByClick: 3, replacedByNewAttempt: 10 } as const;

const CredentialsSchema = z.object({
  serviceId: z.union([z.string(), z.number()]).transform(String),
  merchantId: z.union([z.string(), z.number()]).transform(String),
  merchantUserId: z.union([z.string(), z.number()]).transform(String).optional(),
  secretKey: z.string().min(1),
});
export type ClickCredentials = z.infer<typeof CredentialsSchema>;

export function parseClickCredentials(secret: string | null): ClickCredentials | null {
  if (!secret) return null;
  try {
    const parsed = CredentialsSchema.safeParse(JSON.parse(secret));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The signature of a request, from the fields exactly as they arrived. */
export function clickSignature(
  f: {
    readonly click_trans_id: string;
    readonly service_id: string;
    readonly merchant_trans_id: string;
    readonly merchant_prepare_id?: string;
    readonly amount: string;
    readonly action: string;
    readonly sign_time: string;
  },
  secretKey: string,
): string {
  return createHash('md5')
    .update(
      f.click_trans_id +
        f.service_id +
        secretKey +
        f.merchant_trans_id +
        (f.action === '1' ? (f.merchant_prepare_id ?? '') : '') +
        f.amount +
        f.action +
        f.sign_time,
    )
    .digest('hex');
}

/** "1000", "1000.5" or "1000.50" so'm as whole tiyin; null for anything else. No floats. */
export function clickAmountToTiyin(amount: string): bigint | null {
  const m = /^(\d{1,15})(?:\.(\d{1,2}))?$/.exec(amount);
  if (!m) return null;
  return BigInt(m[1] ?? '0') * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
}

/** Click sends local Tashkent time, `YYYY-MM-DD HH:mm:ss`. */
function signTimeMs(signTime: string, fallback: UnixMs): UnixMs {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(signTime);
  if (!m) return fallback;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return unixMsFromBigInt(BigInt(Date.UTC(y, mo - 1, d, h - 5, mi, s)));
}

const Fields = z.object({
  click_trans_id: z.string().regex(/^\d{1,19}$/),
  service_id: z.string().regex(/^\d{1,10}$/),
  merchant_trans_id: z.string().min(1).max(64),
  merchant_prepare_id: z
    .string()
    .regex(/^\d{1,10}$/)
    .optional(),
  amount: z.string().min(1).max(20),
  action: z.string().min(1).max(3),
  error: z.string().regex(/^-?\d{1,6}$/),
  sign_time: z.string().min(1).max(30),
  sign_string: z.string().regex(/^[0-9a-fA-F]{32}$/),
});

const NOT_PAYABLE = new Set(['cancelled', 'returned', 'closed']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ClickAnswer = Record<string, string | number>;

export class ClickShopApi {
  constructor(
    private readonly o: {
      readonly store: CloudPaymentStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  private async account(
    organizationId: string,
  ): Promise<{ environment: PaymentEnvironmentKey; credentials: ClickCredentials } | null> {
    if (!UUID.test(organizationId)) return null;
    const context = { organizationId };
    const [enabled, environment] = await Promise.all([
      this.o.settings.get(PAYMENT_SETTINGS.click.enabled, context),
      this.o.settings.get(PAYMENT_SETTINGS.click.environment, context),
    ]);
    if (!enabled) return null;
    const credentials = parseClickCredentials(
      await this.o.settings.getSecret(paymentSecretKey('click', environment), context),
    );
    return credentials ? { environment, credentials } : null;
  }

  /**
   * Answers one Prepare or Complete call. `action` is which address was called, so a Complete
   * sent to the Prepare address is refused. The answer is always a JSON object with `error`.
   */
  async handle(request: {
    readonly organizationId: string;
    readonly action: 0 | 1;
    readonly form: Record<string, unknown>;
  }): Promise<ClickAnswer> {
    const refuse = (error: number, echo: ClickAnswer = {}): ClickAnswer => ({
      ...echo,
      error,
      error_note: NOTES[error] ?? 'Error',
    });
    const parsed = Fields.safeParse(request.form);
    if (!parsed.success) return refuse(CLICK_ERRORS.badRequest);
    const f = parsed.data;
    const echo = { click_trans_id: f.click_trans_id, merchant_trans_id: f.merchant_trans_id };

    // The signature first: nothing about orders is revealed to an unsigned caller.
    const account = await this.account(request.organizationId);
    const expected = Buffer.from(clickSignature(f, account?.credentials.secretKey ?? ''));
    const given = Buffer.from(f.sign_string.toLowerCase());
    const signed = expected.length === given.length && timingSafeEqual(expected, given);
    if (!account || !signed || f.service_id !== account.credentials.serviceId) {
      return refuse(CLICK_ERRORS.signCheckFailed, echo);
    }
    if (f.action !== String(request.action)) return refuse(CLICK_ERRORS.actionNotFound, echo);
    if (request.action === 1 && f.merchant_prepare_id === undefined) {
      return refuse(CLICK_ERRORS.badRequest, echo);
    }
    const amountTiyin = clickAmountToTiyin(f.amount);
    if (amountTiyin === null || amountTiyin <= 0n)
      return refuse(CLICK_ERRORS.incorrectAmount, echo);

    const nowMs = this.o.clock.nowMs();
    const clickFailed = Number(f.error) < 0;
    try {
      return await this.o.store.transact(
        {
          organizationId: request.organizationId as UuidV7,
          provider: 'click',
          environment: account.environment,
          nowMs,
        },
        async (tx): Promise<ClickAnswer> => {
          if (request.action === 0) {
            const again = await tx.findByProviderId(f.click_trans_id);
            if (again) {
              if (again.state === 2) return refuse(CLICK_ERRORS.alreadyPaid, echo);
              if (again.state < 0) return refuse(CLICK_ERRORS.transactionCancelled, echo);
              if (again.amountTiyin !== amountTiyin)
                return refuse(CLICK_ERRORS.incorrectAmount, echo);
              return { ...echo, merchant_prepare_id: again.seqNo, ...refuse(0) };
            }
            const order = await tx.findOrder(f.merchant_trans_id);
            if (!order || order.paymentMethod !== 'click' || NOT_PAYABLE.has(order.status)) {
              return refuse(CLICK_ERRORS.orderNotFound, echo);
            }
            if (order.payableTiyin !== amountTiyin)
              return refuse(CLICK_ERRORS.incorrectAmount, echo);
            if (clickFailed) return refuse(CLICK_ERRORS.transactionCancelled, echo);
            const live = await tx.findLiveForOrder(order.id);
            if (live?.state === 2) return refuse(CLICK_ERRORS.alreadyPaid, echo);
            if (live) {
              // The customer started again: Click gives every attempt a new id. The abandoned
              // attempt is closed, so only one attempt can ever be completed for an order.
              await tx.markCancelled(live.id, -1, CLICK_REASON.replacedByNewAttempt);
            }
            const created = await tx.insert({
              providerTransactionId: f.click_trans_id,
              orderId: order.id,
              amountTiyin,
              providerTimeMs: signTimeMs(f.sign_time, nowMs),
            });
            if (!created) return refuse(CLICK_ERRORS.failedToUpdate, echo);
            return { ...echo, merchant_prepare_id: created.seqNo, ...refuse(0) };
          }

          const t = await tx.findBySeqNo(Number(f.merchant_prepare_id));
          if (
            !t ||
            t.providerTransactionId !== f.click_trans_id ||
            t.orderId !== f.merchant_trans_id
          ) {
            return refuse(CLICK_ERRORS.transactionNotFound, echo);
          }
          if (t.amountTiyin !== amountTiyin) return refuse(CLICK_ERRORS.incorrectAmount, echo);
          if (t.state === 2) return refuse(CLICK_ERRORS.alreadyPaid, echo);
          if (t.state < 0) return refuse(CLICK_ERRORS.transactionCancelled, echo);
          if (clickFailed) {
            // Click reports that the charge failed: the payment is annulled here too.
            await tx.markCancelled(t.id, -1, CLICK_REASON.reportedByClick);
            return refuse(CLICK_ERRORS.transactionCancelled, echo);
          }
          const done = await tx.markPerformed(t.id);
          return { ...echo, merchant_confirm_id: done.seqNo, ...refuse(0) };
        },
      );
    } catch {
      // Never leak what went wrong inside; Click retries on this code.
      return refuse(CLICK_ERRORS.failedToUpdate, echo);
    }
  }
}

/** Where a customer is sent to pay: Click's own page with the order in it. */
export function clickCheckoutUrl(p: {
  readonly credentials: Pick<ClickCredentials, 'serviceId' | 'merchantId' | 'merchantUserId'>;
  readonly orderId: string;
  readonly amountTiyin: bigint;
  readonly returnUrl?: string;
}): string {
  const q = new URLSearchParams({
    service_id: p.credentials.serviceId,
    merchant_id: p.credentials.merchantId,
    amount: `${String(p.amountTiyin / 100n)}.${String(p.amountTiyin % 100n).padStart(2, '0')}`,
    transaction_param: p.orderId,
  });
  if (p.credentials.merchantUserId) q.set('merchant_user_id', p.credentials.merchantUserId);
  if (p.returnUrl) q.set('return_url', p.returnUrl);
  return `https://my.click.uz/services/pay/?${q.toString()}`;
}
