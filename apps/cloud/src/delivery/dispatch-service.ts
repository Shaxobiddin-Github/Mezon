import type {
  AcceptOfferResult,
  CloudDeliveryStore,
  CloudDispatchStore,
  CourierStatus,
  CourierTransport,
  DeliveryOrderRow,
  DispatchRow,
  OfferRow,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import type { SettingsService } from '../settings/settings-service.js';
import { buildDispatchPlan, pickCouriers, stepDispatch } from './dispatch-plan.js';
import { DISCIPLINE_SETTINGS, type DispatchStage, loadDispatchRules } from './dispatch-settings.js';
import { type GeoPoint, loadDeliveryPricingRules } from './pricing.js';

/**
 * Finds a courier for an order (specification 6.1): the merchant's own courier first, then the
 * nearest drivers one by one, then wider circles, and at the end the dispatcher. `tick` is
 * called by a timer; it is safe to call it as often as one likes.
 */
export class DispatchService {
  constructor(
    private readonly o: {
      readonly store: CloudDispatchStore;
      readonly orders: CloudDeliveryStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  async setPresence(p: {
    readonly accountId: string;
    readonly employerOrganizationId?: string | null;
    readonly status: CourierStatus;
    readonly transport: CourierTransport;
    readonly at?: GeoPoint | null;
  }): Promise<void> {
    await this.o.store.setPresence({
      accountId: p.accountId,
      employerOrganizationId: p.employerOrganizationId ?? null,
      status: p.status,
      transport: p.transport,
      lat: p.at?.lat ?? null,
      lon: p.at?.lon ?? null,
      nowMs: this.o.clock.nowMs(),
    });
  }

  private async onlineCouriers(locationMaxAgeSec: number) {
    const freshAfterMs = unixMsFromBigInt(
      BigInt(this.o.clock.nowMs()) - BigInt(locationMaxAgeSec) * 1000n,
    );
    return this.o.store.listOnlineCouriers(freshAfterMs);
  }

  /** Starts the search and makes the first offers. Starting twice changes nothing. */
  async start(order: DeliveryOrderRow): Promise<DispatchRow> {
    const context = { regionId: order.regionId, organizationId: order.organizationId };
    const rules = await loadDispatchRules(this.o.settings, context);
    const couriers = await this.onlineCouriers(rules.locationMaxAgeSec);
    const platformOnline = couriers.filter((c) => c.employerOrganizationId === null).length;
    await this.o.store.startDispatch({
      orderId: order.id,
      orderOrganizationId: order.organizationId,
      planJson: JSON.stringify(buildDispatchPlan(rules, platformOnline)),
      nowMs: this.o.clock.nowMs(),
    });
    await this.tickOrder(order.id);
    const dispatch = await this.o.store.getDispatch(order.id);
    if (!dispatch) throw new Error('dispatch vanished after start');
    return dispatch;
  }

  /** Looks at one search and moves it on if its time has come. */
  async tickOrder(orderId: string): Promise<void> {
    const dispatch = await this.o.store.getDispatch(orderId);
    if (dispatch?.state !== 'searching') return;
    const order = await this.o.orders.getOrder(
      dispatch.orderOrganizationId as UuidV7,
      dispatch.orderId,
    );
    if (!order) return;
    const context = { regionId: order.regionId, organizationId: order.organizationId };
    const [rules, pricing] = await Promise.all([
      loadDispatchRules(this.o.settings, context),
      loadDeliveryPricingRules(this.o.settings, context),
    ]);
    const couriers = await this.onlineCouriers(rules.locationMaxAgeSec);
    const plan = JSON.parse(dispatch.planJson) as DispatchStage[];
    const facts = {
      organizationId: order.organizationId,
      pickup:
        order.pickupLat !== null && order.pickupLon !== null
          ? { lat: order.pickupLat, lon: order.pickupLon }
          : null,
      weightG: order.weightG,
      distanceM: order.distanceM,
    };
    const nowMs = this.o.clock.nowMs();
    await this.o.store.step(orderId, nowMs, (locked, offers) =>
      stepDispatch(
        locked,
        offers,
        plan,
        (stage, refused) =>
          pickCouriers(stage, facts, couriers, rules, pricing.roadFactorPermille, refused),
        nowMs,
      ),
    );
  }

  /** Moves on every search whose time has come. Returns how many it looked at. */
  async tick(limit = 100): Promise<number> {
    const due = await this.o.store.listDueOrderIds(this.o.clock.nowMs(), limit);
    for (const orderId of due) await this.tickOrder(orderId);
    await this.putUnresponsiveOffline();
    return due.length;
  }

  /**
   * A courier who leaves several offers in a row unanswered is not at the phone: such a courier
   * goes offline, so orders stop waiting on them, and switches back on by hand. Returns who.
   */
  async putUnresponsiveOffline(): Promise<string[]> {
    const missed = await this.o.settings.get(DISCIPLINE_SETTINGS.missedOffersOffline, {});
    return this.o.store.putUnresponsiveOffline(missed, this.o.clock.nowMs());
  }

  async accept(courierAccountId: string, orderId: string): Promise<AcceptOfferResult> {
    return this.o.store.acceptOffer({ orderId, courierAccountId, nowMs: this.o.clock.nowMs() });
  }

  async decline(courierAccountId: string, orderId: string): Promise<void> {
    const nowMs = this.o.clock.nowMs();
    const closed = await this.o.store.declineOffer({ orderId, courierAccountId, nowMs });
    // The next courier should not wait for the timer.
    if (closed) await this.tickOrder(orderId);
  }

  /** To be called after every status move of an order: an ended order frees its courier. */
  async orderMoved(order: Pick<DeliveryOrderRow, 'id' | 'status'>): Promise<void> {
    const nowMs = this.o.clock.nowMs();
    if (order.status === 'cancelled') {
      await this.o.store.endDispatch({ orderId: order.id, state: 'cancelled', nowMs });
    } else if (
      order.status === 'delivered' ||
      order.status === 'returned' ||
      order.status === 'closed'
    ) {
      await this.o.store.endDispatch({ orderId: order.id, state: 'finished', nowMs });
    }
  }

  async get(orderId: string): Promise<DispatchRow | null> {
    return this.o.store.getDispatch(orderId);
  }

  async offers(orderId: string): Promise<OfferRow[]> {
    return this.o.store.listOffers(orderId);
  }

  async openOffers(courierAccountId: string): Promise<OfferRow[]> {
    return this.o.store.listOpenOffers(courierAccountId, this.o.clock.nowMs());
  }
}
