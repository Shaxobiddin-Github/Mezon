import type {
  CloudDeliveryStore,
  DeliveryActorKind,
  DeliveryCourierKind,
  DeliveryOrderPatch,
  DeliveryOrderRow,
  DeliveryOrderSource,
  DeliveryOrderStatus,
  DeliveryPaymentMethod,
  DeliveryTransitionRow,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt, unixMsToBigInt } from '@mezon/domain';
import { resolveModules } from '../runtime/modules.js';
import type { SettingsService } from '../settings/settings-service.js';
import {
  DELIVERY_ORDER_SETTINGS,
  type DeliveryOrderRules,
  loadDeliveryOrderRules,
} from './order-settings.js';
import { checkMove } from './order-states.js';
import {
  type GeoPoint,
  estimateRoadMeters,
  loadDeliveryPricingRules,
  quoteDelivery,
  straightLineMeters,
} from './pricing.js';

export class DeliveryOrderError extends Error {
  constructor(
    readonly code: string,
    /** The order as it stood when the request was refused, when there is one. */
    readonly order: DeliveryOrderRow | null = null,
  ) {
    super(code);
    this.name = 'DeliveryOrderError';
  }
}

export interface DeliveryActor {
  readonly kind: DeliveryActorKind;
  readonly id: string | null;
}

export interface PlaceDeliveryOrderInput {
  readonly organizationId: UuidV7;
  readonly storeId: UuidV7;
  readonly regionId?: string | null;
  readonly kind?: string;
  readonly source: DeliveryOrderSource;
  readonly actor: DeliveryActor;
  readonly shopOrderId?: string | null;
  readonly customerAccountId?: string | null;
  readonly customerName?: string | null;
  readonly customerPhone: string;
  readonly pickup?: GeoPoint | null;
  readonly drop?: GeoPoint | null;
  readonly dropAddress?: string | null;
  readonly dropLandmark?: string | null;
  readonly goodsTotalTiyin: bigint;
  readonly weightG?: number | null;
  readonly errand?: boolean;
  /** The floor the goods are carried up to, and a rush order: both may carry a surcharge. */
  readonly floor?: number | null;
  readonly urgent?: boolean;
  /** The merchant offers free delivery for this order. */
  readonly merchantPays?: boolean;
  /** A price a dispatcher named, for an address without a map point or beyond the last tier. */
  readonly dispatcherFeeTiyin?: bigint | null;
  readonly paymentMethod?: DeliveryPaymentMethod;
}

export interface MoveDeliveryOrderInput {
  readonly organizationId: UuidV7;
  readonly orderId: string;
  readonly to: DeliveryOrderStatus;
  readonly actor: DeliveryActor;
  readonly note?: string | null;
  readonly cancelReason?: string | null;
  readonly prepMinutes?: number | null;
  /** The merchant's own courier taking the order, when the merchant marks it as on the way. */
  readonly ownCourierAccountId?: string | null;
  readonly at?: GeoPoint | null;
  /** When it happened on the device (offline queue); the server time is used when absent. */
  readonly occurredAtMs?: UnixMs;
}

const MINUTE_MS = 60_000n;

/** When the status an order has just entered runs past its limit. */
export function deadlineFor(
  status: DeliveryOrderStatus,
  order: { readonly prepMinutes: number | null; readonly distanceM: number | null },
  rules: DeliveryOrderRules,
  nowMs: UnixMs,
): UnixMs | null {
  const after = (min: number) => unixMsFromBigInt(unixMsToBigInt(nowMs) + BigInt(min) * MINUTE_MS);
  switch (status) {
    case 'new':
      return after(rules.acceptLimitMin);
    case 'preparing':
      return after((order.prepMinutes ?? 0) + rules.prepSlackMin);
    case 'ready':
      return after(rules.courierArrivalLimitMin);
    case 'on_the_way':
      return after(Math.ceil((order.distanceM ?? 0) / rules.roadSpeedMPerMin) + rules.roadSlackMin);
    case 'delivered':
    case 'returned':
      return after(rules.closeLimitMin);
    case 'accepted':
    case 'closed':
    case 'cancelled':
      return null;
  }
}

/**
 * Orders of the delivery platform: placing one with a frozen price, and moving it through its
 * life cycle. Every move is checked by `checkMove` on the locked row and lands in the journal.
 */
export class DeliveryOrderService {
  constructor(
    private readonly o: {
      readonly store: CloudDeliveryStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
      /** Says whether an online payment for the order has been completed. */
      readonly isPaid?: (organizationId: UuidV7, orderId: string) => Promise<boolean>;
      /**
       * Told about a placed order and about every completed move, after it is committed (the
       * courier search and the cash journal listen).
       */
      readonly onMoved?: (order: DeliveryOrderRow) => Promise<void>;
    },
  ) {}

  async place(input: PlaceDeliveryOrderInput): Promise<DeliveryOrderRow> {
    const context = { regionId: input.regionId, organizationId: input.organizationId };
    const modules = await resolveModules(this.o.settings, context);
    if (!modules.delivery) throw new DeliveryOrderError('DELIVERY_NOT_AVAILABLE');

    const [orderRules, pricing] = await Promise.all([
      loadDeliveryOrderRules(this.o.settings, context),
      loadDeliveryPricingRules(this.o.settings, context),
    ]);

    const nowMs = this.o.clock.nowMs();
    let distanceM: number | null = null;
    let feeTiyin: bigint | null = null;
    let customerFeeTiyin: bigint | null = null;
    if (input.pickup && input.drop) {
      const quote = quoteDelivery(
        {
          distanceM: estimateRoadMeters(
            straightLineMeters(input.pickup, input.drop),
            pricing.roadFactorPermille,
          ),
          weightG: input.weightG,
          errand: input.errand,
          byOperator: input.source === 'operator',
          merchantPays: input.merchantPays,
          kind: input.kind ?? 'goods',
          floor: input.floor,
          urgent: input.urgent,
          nowMs: Number(nowMs),
        },
        pricing,
      );
      distanceM = quote.distanceM;
      if (quote.status === 'ok') {
        feeTiyin = BigInt(quote.totalTiyin);
        customerFeeTiyin = BigInt(quote.customerPaysTiyin);
      }
    }
    if (feeTiyin === null || customerFeeTiyin === null) {
      // No map point, or farther than the fee table reaches: only a dispatcher's price will do.
      const named = input.dispatcherFeeTiyin;
      if (named === null || named === undefined || named < 0n) {
        throw new DeliveryOrderError('DELIVERY_FEE_UNKNOWN');
      }
      feeTiyin = named;
      customerFeeTiyin = input.merchantPays === true ? 0n : named;
    }

    const placed = await this.o.store.createOrder({
      organizationId: input.organizationId,
      storeId: input.storeId,
      regionId: input.regionId ?? null,
      kind: input.kind ?? 'goods',
      source: input.source,
      deadlineAtMs: deadlineFor('new', { prepMinutes: null, distanceM }, orderRules, nowMs),
      shopOrderId: input.shopOrderId ?? null,
      customerAccountId: input.customerAccountId ?? null,
      customerName: input.customerName ?? null,
      customerPhone: input.customerPhone,
      pickupLat: input.pickup?.lat ?? null,
      pickupLon: input.pickup?.lon ?? null,
      dropAddress: input.dropAddress ?? null,
      dropLandmark: input.dropLandmark ?? null,
      dropLat: input.drop?.lat ?? null,
      dropLon: input.drop?.lon ?? null,
      goodsTotalTiyin: input.goodsTotalTiyin,
      deliveryFeeTiyin: feeTiyin,
      customerDeliveryFeeTiyin: customerFeeTiyin,
      distanceM,
      weightG: input.weightG ?? null,
      paymentMethod: input.paymentMethod ?? 'cash',
      entry: {
        actorKind: input.actor.kind,
        actorId: input.actor.id,
        reason: null,
        note: null,
        lat: null,
        lon: null,
        occurredAtMs: nowMs,
      },
      nowMs,
    });
    await this.o.onMoved?.(placed);
    return placed;
  }

  async move(input: MoveDeliveryOrderInput): Promise<DeliveryOrderRow> {
    const current = await this.o.store.getOrder(input.organizationId, input.orderId);
    if (!current) throw new DeliveryOrderError('ORDER_NOT_FOUND');
    const rules = await loadDeliveryOrderRules(this.o.settings, {
      regionId: current.regionId,
      organizationId: input.organizationId,
    });
    if (current.paymentMethod !== 'cash' && this.o.isPaid) {
      // An order paid online does not move on until the money has arrived.
      const before = await this.o.settings.get(DELIVERY_ORDER_SETTINGS.onlinePaymentBefore, {
        regionId: current.regionId,
        organizationId: input.organizationId,
      });
      if (before === input.to && !(await this.o.isPaid(input.organizationId, current.id))) {
        throw new DeliveryOrderError('PAYMENT_REQUIRED', current);
      }
    }
    const nowMs = this.o.clock.nowMs();
    const note = input.note?.trim() ? input.note.trim() : null;
    const cancelReason = input.to === 'cancelled' ? (input.cancelReason ?? null) : null;

    const result = await this.o.store.moveOrder({
      organizationId: input.organizationId,
      orderId: input.orderId,
      nowMs,
      entry: {
        actorKind: input.actor.kind,
        actorId: input.actor.id,
        reason: cancelReason,
        note,
        lat: input.at?.lat ?? null,
        lon: input.at?.lon ?? null,
        occurredAtMs: input.occurredAtMs ?? nowMs,
      },
      // Runs on the locked row: of two requests that arrive together the second sees the
      // status the first one left and is refused.
      decide: (order) => {
        const refusal = checkMove(
          {
            from: order.status,
            to: input.to,
            actorKind: input.actor.kind,
            actorId: input.actor.id,
            note,
            cancelReason,
            prepMinutes: input.prepMinutes ?? null,
            courierAccountId: order.courierAccountId,
            courierKind: order.courierKind,
          },
          rules,
        );
        if (refusal) return { ok: false, code: refusal };

        const prepMinutes = input.to === 'preparing' ? (input.prepMinutes ?? null) : null;
        let courier: { accountId: string | null; kind: DeliveryCourierKind } | null = null;
        if (input.to === 'on_the_way' && order.courierKind === null) {
          // Nobody was assigned, so the merchant's own courier carries it.
          courier = { accountId: input.ownCourierAccountId ?? null, kind: 'own' };
        }
        const patch: DeliveryOrderPatch = {
          deadlineAtMs: deadlineFor(
            input.to,
            { prepMinutes: prepMinutes ?? order.prepMinutes, distanceM: order.distanceM },
            rules,
            nowMs,
          ),
          ...(prepMinutes !== null ? { prepMinutes } : {}),
          ...(courier ? { courierAccountId: courier.accountId, courierKind: courier.kind } : {}),
          ...(cancelReason !== null ? { cancelReason } : {}),
        };
        return { ok: true, to: input.to, patch };
      },
    });
    if (!result.ok) throw new DeliveryOrderError(result.code, result.order);
    await this.o.onMoved?.(result.order);
    return result.order;
  }

  /**
   * Cancels the orders nobody accepted in time (specification 3: the system cancels and the
   * customer is told). Called by a timer; safe to call as often as one likes: an order that was
   * accepted in the meantime is refused on its locked row and left alone. Returns the cancelled.
   */
  async cancelUnaccepted(limit = 100): Promise<DeliveryOrderRow[]> {
    const due = await this.o.store.listPastDeadline('new', this.o.clock.nowMs(), limit);
    const cancelled: DeliveryOrderRow[] = [];
    for (const { organizationId, orderId } of due) {
      const order = await this.o.store.getOrder(organizationId, orderId);
      if (!order) continue;
      const rules = await loadDeliveryOrderRules(this.o.settings, {
        regionId: order.regionId,
        organizationId,
      });
      try {
        cancelled.push(
          await this.move({
            organizationId,
            orderId,
            to: 'cancelled',
            actor: { kind: 'system', id: null },
            cancelReason: rules.autoCancelReason,
          }),
        );
      } catch (err) {
        // Accepted or cancelled a moment ago: nothing to do. Anything else is a real failure.
        if (!(err instanceof DeliveryOrderError)) throw err;
      }
    }
    return cancelled;
  }

  async list(
    organizationId: UuidV7,
    filter: Parameters<CloudDeliveryStore['listOrders']>[1],
  ): Promise<DeliveryOrderRow[]> {
    return this.o.store.listOrders(organizationId, filter);
  }

  async get(organizationId: UuidV7, orderId: string): Promise<DeliveryOrderRow | null> {
    return this.o.store.getOrder(organizationId, orderId);
  }

  async history(organizationId: UuidV7, orderId: string): Promise<DeliveryTransitionRow[]> {
    return this.o.store.listTransitions(organizationId, orderId);
  }
}
