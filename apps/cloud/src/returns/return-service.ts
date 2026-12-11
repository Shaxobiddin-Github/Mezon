import type {
  CloudDeliveryStore,
  CloudLedgerStore,
  CloudReturnStore,
  DeliveryOrderRow,
  LedgerLine,
  ReturnKind,
  ReturnPatch,
  ReturnPayer,
  ReturnRequesterKind,
  ReturnRow,
  ReturnStatus,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsToBigInt } from '@mezon/domain';
import { LEDGER_SETTINGS, businessDayOf } from '../delivery/ledger.js';
import type { SettingsService } from '../settings/settings-service.js';
import { type ReturnReasonRule, type ReturnRules, loadReturnRules } from './return-settings.js';

export class ReturnError extends Error {
  constructor(
    readonly code: string,
    /** The request as it stood when the answer was refused, when there is one. */
    readonly row: ReturnRow | null = null,
  ) {
    super(code);
    this.name = 'ReturnError';
  }
}

export type ReturnRefusal =
  | 'RETURN_REASON_UNKNOWN'
  | 'RETURN_REASON_NOT_FOR_KIND'
  | 'ORDER_KIND_NOT_RETURNABLE'
  | 'ORDER_NOT_DELIVERED'
  | 'RETURN_WINDOW_PASSED'
  | 'PHOTO_REQUIRED'
  | 'EXCHANGE_NOT_OFFERED'
  | 'NOT_YOUR_ORDER'
  | 'REFUND_AMOUNT_INVALID';

type OrderForReturn = Pick<
  DeliveryOrderRow,
  | 'id'
  | 'organizationId'
  | 'kind'
  | 'status'
  | 'paymentMethod'
  | 'customerAccountId'
  | 'courierAccountId'
  | 'courierKind'
  | 'goodsTotalTiyin'
  | 'deliveryFeeTiyin'
  | 'customerDeliveryFeeTiyin'
>;

export interface ReturnAsk {
  readonly kind: ReturnKind;
  readonly reason: string;
  readonly requesterKind: ReturnRequesterKind;
  readonly requesterId: string | null;
  readonly photoCount: number;
  /** Part of the goods money, for a return of some of the goods; the whole sum when absent. */
  readonly goodsRefundTiyin?: bigint | null;
}

export interface ReturnTerms {
  readonly rule: ReturnReasonRule;
  readonly goodsRefundTiyin: bigint;
  readonly deliveryRefundTiyin: bigint;
  readonly payer: ReturnPayer;
}

/**
 * Whether a request may be opened, and on what terms (specification 12.4). Pure.
 * `deliveredAtMs` is null for an order that was never handed over.
 */
export function checkReturnRequest(
  order: OrderForReturn,
  deliveredAtMs: bigint | null,
  ask: ReturnAsk,
  rules: ReturnRules,
  nowMs: UnixMs,
): { ok: true; terms: ReturnTerms } | { ok: false; code: ReturnRefusal } {
  const no = (code: ReturnRefusal) => ({ ok: false as const, code });
  if (deliveredAtMs === null || (order.status !== 'delivered' && order.status !== 'closed')) {
    return no('ORDER_NOT_DELIVERED');
  }
  if (ask.requesterKind === 'customer' && ask.requesterId !== order.customerAccountId) {
    return no('NOT_YOUR_ORDER');
  }
  const rule = rules.reasons.find((r) => r.key === ask.reason);
  if (!rule) return no('RETURN_REASON_UNKNOWN');
  if (rule.orderKinds && !rule.orderKinds.includes(order.kind)) {
    return no('RETURN_REASON_NOT_FOR_KIND');
  }
  if (rules.nonReturnableKinds.includes(order.kind) && !rule.coversNonReturnable) {
    return no('ORDER_KIND_NOT_RETURNABLE');
  }
  if (unixMsToBigInt(nowMs) > deliveredAtMs + BigInt(rule.windowMin) * 60_000n) {
    return no('RETURN_WINDOW_PASSED');
  }
  if (rule.photoRequired && ask.photoCount < 1) return no('PHOTO_REQUIRED');
  if (ask.kind === 'exchange' && !rule.exchangeAllowed) return no('EXCHANGE_NOT_OFFERED');

  // An exchange moves goods, not money: the new delivery is an order of its own.
  let goodsRefundTiyin = 0n;
  let deliveryRefundTiyin = 0n;
  if (ask.kind === 'refund') {
    goodsRefundTiyin = ask.goodsRefundTiyin ?? order.goodsTotalTiyin;
    if (goodsRefundTiyin <= 0n || goodsRefundTiyin > order.goodsTotalTiyin) {
      return no('REFUND_AMOUNT_INVALID');
    }
    deliveryRefundTiyin = rule.refundDeliveryFee ? order.customerDeliveryFeeTiyin : 0n;
  }
  // The merchant's own courier is the merchant's staff: the merchant answers for the road too.
  const payer: ReturnPayer =
    rule.payer === 'courier' && order.courierKind === 'platform' && order.courierAccountId !== null
      ? 'courier'
      : 'merchant';
  return { ok: true, terms: { rule, goodsRefundTiyin, deliveryRefundTiyin, payer } };
}

/**
 * The money lines of an approved request: the customer gets the refund back from whoever bears
 * it. Cash orders only; a refund of an online payment goes through the payment provider.
 * Pure. The lines sum to zero.
 */
export function returnLinesFor(
  order: Pick<OrderForReturn, 'organizationId' | 'paymentMethod' | 'courierAccountId'>,
  ret: Pick<ReturnRow, 'status' | 'goodsRefundTiyin' | 'deliveryRefundTiyin' | 'payer'>,
): LedgerLine[] {
  if (ret.status !== 'approved' || order.paymentMethod !== 'cash') return [];
  const refund = ret.goodsRefundTiyin + ret.deliveryRefundTiyin;
  if (refund <= 0n) return [];
  const from: LedgerLine =
    ret.payer === 'merchant'
      ? { account: 'merchant_cash', ownerId: order.organizationId, amountTiyin: -refund }
      : ret.payer === 'courier'
        ? { account: 'courier_balance', ownerId: order.courierAccountId, amountTiyin: -refund }
        : { account: 'risk_fund', ownerId: null, amountTiyin: -refund };
  return [
    { ...from, memo: 'return_refund' },
    { account: 'customer', ownerId: null, amountTiyin: refund, memo: 'return_refund' },
  ];
}

export interface RequestReturnInput {
  readonly organizationId: UuidV7;
  readonly orderId: string;
  readonly kind: ReturnKind;
  readonly reason: string;
  readonly actor: { readonly kind: ReturnRequesterKind; readonly id: string | null };
  readonly note?: string | null;
  readonly photoRefs?: readonly string[];
  readonly goodsRefundTiyin?: bigint | null;
  readonly ticketId?: string | null;
}

export interface DispatcherDecisionInput {
  readonly organizationId: UuidV7;
  readonly returnId: string;
  readonly approve: boolean;
  readonly by: string;
  readonly note?: string | null;
  /** The dispatcher's own terms; the stored ones stay when absent. */
  readonly payer?: ReturnPayer;
  readonly goodsRefundTiyin?: bigint;
  readonly deliveryRefundTiyin?: bigint;
}

const OPEN: readonly ReturnStatus[] = ['requested', 'merchant_approved', 'merchant_rejected'];
const clean = (text: string | null | undefined) => (text?.trim() ? text.trim() : null);

/**
 * Returns and exchanges of delivered orders (specification 12.4): the request, the merchant's
 * answer, the dispatcher's decision, and the refund in the money journal.
 */
export class ReturnService {
  constructor(
    private readonly o: {
      readonly store: CloudReturnStore;
      readonly orders: CloudDeliveryStore;
      readonly ledger: CloudLedgerStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  private async order(organizationId: UuidV7, orderId: string): Promise<DeliveryOrderRow> {
    const order = await this.o.orders.getOrder(organizationId, orderId);
    if (!order) throw new ReturnError('ORDER_NOT_FOUND');
    return order;
  }

  private rules(order: DeliveryOrderRow): Promise<ReturnRules> {
    return loadReturnRules(this.o.settings, {
      regionId: order.regionId,
      organizationId: order.organizationId,
    });
  }

  /** The reasons offered for an order of this merchant, for the form the customer fills in. */
  async reasonsFor(context: {
    readonly regionId?: string | null;
    readonly organizationId?: string | null;
  }): Promise<readonly ReturnReasonRule[]> {
    const rules = await loadReturnRules(this.o.settings, context);
    return rules.enabled ? rules.reasons : [];
  }

  async request(input: RequestReturnInput): Promise<ReturnRow> {
    const order = await this.order(input.organizationId, input.orderId);
    const rules = await this.rules(order);
    if (!rules.enabled) throw new ReturnError('RETURNS_NOT_AVAILABLE');

    // The server's own time of the hand-over, not what a device reported.
    const delivered = (await this.o.orders.listTransitions(input.organizationId, order.id)).find(
      (t) => t.toStatus === 'delivered',
    );
    const photoRefs = (input.photoRefs ?? []).map((p) => p.trim()).filter((p) => p.length > 0);
    const nowMs = this.o.clock.nowMs();
    const checked = checkReturnRequest(
      order,
      delivered?.createdAtMs ?? null,
      {
        kind: input.kind,
        reason: input.reason,
        requesterKind: input.actor.kind,
        requesterId: input.actor.id,
        photoCount: photoRefs.length,
        goodsRefundTiyin: input.goodsRefundTiyin,
      },
      rules,
      nowMs,
    );
    if (!checked.ok) throw new ReturnError(checked.code);

    const row = await this.o.store.create({
      organizationId: input.organizationId,
      orderId: order.id,
      regionId: order.regionId,
      ticketId: input.ticketId ?? null,
      kind: input.kind,
      reason: input.reason,
      requestedByKind: input.actor.kind,
      requestedById: input.actor.id,
      customerNote: clean(input.note),
      photoRefs,
      goodsRefundTiyin: checked.terms.goodsRefundTiyin,
      deliveryRefundTiyin: checked.terms.deliveryRefundTiyin,
      payer: checked.terms.payer,
      nowMs,
    });
    if (!row) throw new ReturnError('RETURN_ALREADY_OPEN');
    return row;
  }

  /**
   * The merchant's answer. A refusal always goes on to the dispatcher. An agreement is final
   * only where the second look is switched off; then the refund is written at once.
   */
  async merchantDecide(input: {
    readonly organizationId: UuidV7;
    readonly returnId: string;
    readonly approve: boolean;
    readonly by: string;
    readonly note?: string | null;
  }): Promise<ReturnRow> {
    const current = await this.o.store.get(input.organizationId, input.returnId);
    if (!current) throw new ReturnError('RETURN_NOT_FOUND');
    const order = await this.order(input.organizationId, current.orderId);
    const rules = await this.rules(order);
    const note = clean(input.note);
    const result = await this.o.store.decide({
      organizationId: input.organizationId,
      returnId: input.returnId,
      nowMs: this.o.clock.nowMs(),
      decide: (row) => {
        if (row.status !== 'requested') return { ok: false, code: 'RETURN_ALREADY_ANSWERED' };
        if (!input.approve && note === null) return { ok: false, code: 'NOTE_REQUIRED' };
        const merchant = {
          decision: input.approve ? ('approved' as const) : ('rejected' as const),
          by: input.by,
          note,
        };
        if (!input.approve) return { ok: true, patch: { status: 'merchant_rejected', merchant } };
        if (rules.dispatcherReviewRequired) {
          return { ok: true, patch: { status: 'merchant_approved', merchant } };
        }
        return {
          ok: true,
          patch: {
            status: 'approved',
            merchant,
            final: { byKind: 'merchant', by: input.by, note },
          },
        };
      },
    });
    if (!result.ok) throw new ReturnError(result.code, result.row);
    await this.settle(order, result.row);
    return result.row;
  }

  /**
   * The dispatcher's decision closes the request. The dispatcher may change who pays (for a
   * disputed case: the risk fund) and how much, and must say why when the decision differs from
   * the merchant's answer or is made before the merchant answered.
   */
  async dispatcherDecide(input: DispatcherDecisionInput): Promise<ReturnRow> {
    const current = await this.o.store.get(input.organizationId, input.returnId);
    if (!current) throw new ReturnError('RETURN_NOT_FOUND');
    const order = await this.order(input.organizationId, current.orderId);
    const note = clean(input.note);
    const result = await this.o.store.decide({
      organizationId: input.organizationId,
      returnId: input.returnId,
      nowMs: this.o.clock.nowMs(),
      decide: (row) => {
        if (!OPEN.includes(row.status)) return { ok: false, code: 'RETURN_ALREADY_DECIDED' };
        const final = { byKind: 'dispatcher' as const, by: input.by, note };
        const agreesWithMerchant =
          row.merchantDecision === (input.approve ? 'approved' : 'rejected');
        if (!input.approve) {
          if (note === null) return { ok: false, code: 'NOTE_REQUIRED' };
          return { ok: true, patch: { status: 'rejected', final } };
        }
        const payer = input.payer ?? row.payer;
        const goods = input.goodsRefundTiyin ?? row.goodsRefundTiyin;
        const delivery = input.deliveryRefundTiyin ?? row.deliveryRefundTiyin;
        const changed =
          payer !== row.payer ||
          goods !== row.goodsRefundTiyin ||
          delivery !== row.deliveryRefundTiyin;
        if ((!agreesWithMerchant || changed) && note === null) {
          return { ok: false, code: 'NOTE_REQUIRED' };
        }
        if (
          goods < 0n ||
          delivery < 0n ||
          goods > order.goodsTotalTiyin ||
          delivery > order.deliveryFeeTiyin ||
          (row.kind === 'refund' && goods + delivery <= 0n)
        ) {
          return { ok: false, code: 'REFUND_AMOUNT_INVALID' };
        }
        if (
          payer === 'courier' &&
          (order.courierKind !== 'platform' || order.courierAccountId === null)
        ) {
          return { ok: false, code: 'COURIER_REQUIRED' };
        }
        const patch: ReturnPatch = {
          status: 'approved',
          final,
          payer,
          goodsRefundTiyin: goods,
          deliveryRefundTiyin: delivery,
        };
        return { ok: true, patch };
      },
    });
    if (!result.ok) throw new ReturnError(result.code, result.row);
    await this.settle(order, result.row);
    return result.row;
  }

  /**
   * Writes the refund of an approved request into the money journal. Safe to call again: the
   * posting key is the request, and a key is written once. Returns whether lines were added.
   */
  async settle(order: DeliveryOrderRow, ret: ReturnRow): Promise<boolean> {
    const lines = returnLinesFor(order, ret);
    if (lines.length === 0) return false;
    const dayOffsetMin = await this.o.settings.get(LEDGER_SETTINGS.dayOffsetMin, {
      regionId: order.regionId,
    });
    const nowMs = this.o.clock.nowMs();
    return this.o.ledger.post(
      {
        postingKey: `return:${ret.id}`,
        orderId: order.id,
        businessDay: businessDayOf(nowMs, dayOffsetMin),
        occurredAtMs: nowMs,
        lines,
      },
      nowMs,
    );
  }

  /** Settles an approved request again, after a failure between the decision and the journal. */
  async settleAgain(organizationId: UuidV7, returnId: string): Promise<boolean> {
    const ret = await this.o.store.get(organizationId, returnId);
    if (!ret) throw new ReturnError('RETURN_NOT_FOUND');
    return this.settle(await this.order(organizationId, ret.orderId), ret);
  }

  async get(organizationId: UuidV7, returnId: string): Promise<ReturnRow | null> {
    return this.o.store.get(organizationId, returnId);
  }

  /** What waits for an answer: for the merchant's screen and the dispatcher's queue. */
  async listOpen(organizationId: UuidV7): Promise<ReturnRow[]> {
    return this.o.store.list(organizationId, { statuses: OPEN });
  }

  async listForOrder(organizationId: UuidV7, orderId: string): Promise<ReturnRow[]> {
    return this.o.store.list(organizationId, { orderId });
  }
}
