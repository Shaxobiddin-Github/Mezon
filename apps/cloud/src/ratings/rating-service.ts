import type {
  CloudDeliveryStore,
  CloudRatingStore,
  DeliveryOrderRow,
  DeliveryRatingRow,
  RatingTarget,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsToBigInt } from '@mezon/domain';
import type { SettingsService } from '../settings/settings-service.js';
import { type RatingRules, loadRatingRules } from './rating-settings.js';

export class RatingError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'RatingError';
  }
}

const DAY_MS = 86_400_000n;

export type RateRefusal =
  | 'RATINGS_NOT_AVAILABLE'
  | 'ORDER_NOT_DELIVERED'
  | 'NOT_ORDER_CUSTOMER'
  | 'RATING_WINDOW_CLOSED'
  | 'NO_COURIER_TO_RATE'
  | 'STARS_OUT_OF_RANGE'
  | 'COMMENTS_NOT_AVAILABLE'
  | 'COMMENT_TOO_LONG';

export interface RateRequest {
  readonly target: RatingTarget;
  readonly stars: number;
  readonly comment: string | null;
  /** The signed-in customer; null when an operator enters the rating for a phone order. */
  readonly authorAccountId: string | null;
  readonly order: Pick<DeliveryOrderRow, 'status' | 'customerAccountId' | 'courierAccountId'>;
  /** When the order was handed over; null when it never was. */
  readonly deliveredAtMs: bigint | null;
  readonly nowMs: bigint;
}

/** Says whether a rating may be given. Pure: the same answer on the server and in any test. */
export function checkRate(req: RateRequest, rules: RatingRules): RateRefusal | null {
  if (!rules.enabled) return 'RATINGS_NOT_AVAILABLE';
  // A returned or cancelled order was never received, so there is nothing to rate.
  const received = req.order.status === 'delivered' || req.order.status === 'closed';
  if (!received || req.deliveredAtMs === null) return 'ORDER_NOT_DELIVERED';
  if (req.order.customerAccountId !== null && req.order.customerAccountId !== req.authorAccountId) {
    return 'NOT_ORDER_CUSTOMER';
  }
  if (req.nowMs > req.deliveredAtMs + BigInt(rules.windowDays) * DAY_MS) {
    return 'RATING_WINDOW_CLOSED';
  }
  if (req.target === 'courier' && !req.order.courierAccountId) return 'NO_COURIER_TO_RATE';
  if (!Number.isInteger(req.stars) || req.stars < 1 || req.stars > 5) return 'STARS_OUT_OF_RANGE';
  if (req.comment !== null) {
    if (!rules.commentsEnabled) return 'COMMENTS_NOT_AVAILABLE';
    if (req.comment.length > rules.commentMaxLength) return 'COMMENT_TOO_LONG';
  }
  return null;
}

export interface RatingSummary {
  readonly target: RatingTarget;
  readonly targetId: string;
  readonly ratingCount: number;
  /** Average of the visible ratings, one decimal; null until there are enough of them. */
  readonly average: number | null;
  readonly minCount: number;
}

export function summarize(
  target: RatingTarget,
  targetId: string,
  totals: { readonly ratingCount: number; readonly starsSum: number },
  rules: RatingRules,
): RatingSummary {
  const minCount = target === 'merchant' ? rules.merchantMinCount : rules.courierMinCount;
  const enough = totals.ratingCount >= minCount && totals.ratingCount > 0;
  return {
    target,
    targetId,
    ratingCount: totals.ratingCount,
    average: enough ? Math.round((totals.starsSum * 10) / totals.ratingCount) / 10 : null,
    minCount,
  };
}

export interface RateOrderInput {
  readonly organizationId: UuidV7;
  readonly orderId: string;
  readonly target: RatingTarget;
  readonly stars: number;
  readonly comment?: string | null;
  readonly authorAccountId: string | null;
}

/**
 * Ratings of delivered orders: the customer rates the merchant and the courier once each, a
 * moderator hides what breaks the rules, and the rated side may appeal. Hidden ratings stay in
 * the table and leave the average.
 */
export class RatingService {
  constructor(
    private readonly o: {
      readonly store: CloudRatingStore;
      readonly orders: CloudDeliveryStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
    },
  ) {}

  private rules(organizationId: string, regionId?: string | null): Promise<RatingRules> {
    return loadRatingRules(this.o.settings, { regionId, organizationId });
  }

  async rate(input: RateOrderInput): Promise<DeliveryRatingRow> {
    const order = await this.o.orders.getOrder(input.organizationId, input.orderId);
    if (!order) throw new RatingError('ORDER_NOT_FOUND');
    const rules = await this.rules(input.organizationId, order.regionId);
    const journal = await this.o.orders.listTransitions(input.organizationId, input.orderId);
    const delivered = journal.find((t) => t.toStatus === 'delivered');
    const comment = input.comment?.trim() ? input.comment.trim() : null;
    const nowMs = this.o.clock.nowMs();
    const refusal = checkRate(
      {
        target: input.target,
        stars: input.stars,
        comment,
        authorAccountId: input.authorAccountId,
        order,
        // The server's time of the hand-over: a device clock must not stretch the window.
        deliveredAtMs: delivered?.createdAtMs ?? null,
        nowMs: unixMsToBigInt(nowMs),
      },
      rules,
    );
    if (refusal) throw new RatingError(refusal);
    const targetId = input.target === 'merchant' ? order.organizationId : order.courierAccountId;
    if (!targetId) throw new RatingError('NO_COURIER_TO_RATE');
    const rating = await this.o.store.createRating({
      organizationId: input.organizationId,
      orderId: input.orderId,
      target: input.target,
      targetId,
      stars: input.stars,
      comment,
      authorAccountId: input.authorAccountId,
      nowMs,
    });
    if (!rating) throw new RatingError('ALREADY_RATED');
    return rating;
  }

  /** A moderator hides a rating (with a reason) or shows it again. */
  async setHidden(input: {
    readonly organizationId: UuidV7;
    readonly ratingId: string;
    readonly hidden: boolean;
    readonly by: string;
    readonly reason?: string | null;
  }): Promise<DeliveryRatingRow> {
    const reason = input.reason?.trim() ? input.reason.trim() : null;
    if (input.hidden && reason === null) throw new RatingError('REASON_REQUIRED');
    const result = await this.o.store.changeRating({
      organizationId: input.organizationId,
      ratingId: input.ratingId,
      nowMs: this.o.clock.nowMs(),
      decide: (rating) => {
        if ((rating.hiddenAtMs !== null) === input.hidden) {
          return { ok: false, code: input.hidden ? 'ALREADY_HIDDEN' : 'NOT_HIDDEN' };
        }
        return { ok: true, patch: { hidden: input.hidden ? { by: input.by, reason } : null } };
      },
    });
    if (!result.ok) throw new RatingError(result.code);
    return result.rating;
  }

  /** The rated merchant or courier asks a moderator to look at a rating. Once per rating. */
  async appeal(input: {
    readonly organizationId: UuidV7;
    readonly ratingId: string;
    readonly by: string;
    readonly note: string;
  }): Promise<DeliveryRatingRow> {
    const note = input.note.trim();
    if (!note) throw new RatingError('NOTE_REQUIRED');
    const rules = await this.rules(input.organizationId);
    const nowMs = this.o.clock.nowMs();
    const result = await this.o.store.changeRating({
      organizationId: input.organizationId,
      ratingId: input.ratingId,
      nowMs,
      decide: (rating) => {
        if (rating.appealStatus !== null) return { ok: false, code: 'ALREADY_APPEALED' };
        if (unixMsToBigInt(nowMs) > rating.createdAtMs + BigInt(rules.appealWindowDays) * DAY_MS) {
          return { ok: false, code: 'APPEAL_WINDOW_CLOSED' };
        }
        return { ok: true, patch: { appeal: { status: 'open', by: input.by, note } } };
      },
    });
    if (!result.ok) throw new RatingError(result.code);
    return result.rating;
  }

  /** A moderator closes an appeal: upheld hides the rating, rejected leaves it as it is. */
  async resolveAppeal(input: {
    readonly organizationId: UuidV7;
    readonly ratingId: string;
    readonly upheld: boolean;
    readonly by: string;
    readonly reason?: string | null;
  }): Promise<DeliveryRatingRow> {
    const reason = input.reason?.trim() ? input.reason.trim() : null;
    const result = await this.o.store.changeRating({
      organizationId: input.organizationId,
      ratingId: input.ratingId,
      nowMs: this.o.clock.nowMs(),
      decide: (rating) => {
        if (rating.appealStatus !== 'open') return { ok: false, code: 'NO_OPEN_APPEAL' };
        return {
          ok: true,
          patch: {
            appeal: { status: input.upheld ? 'upheld' : 'rejected', by: input.by },
            ...(input.upheld && rating.hiddenAtMs === null
              ? { hidden: { by: input.by, reason: reason ?? 'appeal_upheld' } }
              : {}),
          },
        };
      },
    });
    if (!result.ok) throw new RatingError(result.code);
    return result.rating;
  }

  async forOrder(organizationId: UuidV7, orderId: string): Promise<DeliveryRatingRow[]> {
    return this.o.store.listForOrder(organizationId, orderId);
  }

  async list(input: {
    readonly organizationId: UuidV7;
    readonly target?: RatingTarget;
    readonly includeHidden?: boolean;
    readonly limit?: number;
  }): Promise<DeliveryRatingRow[]> {
    return this.o.store.listRatings({
      organizationId: input.organizationId,
      target: input.target,
      includeHidden: input.includeHidden === true,
      limit: Math.min(Math.max(input.limit ?? 50, 1), 200),
    });
  }

  /** The public figure of a merchant (by organization id) or a courier (by account id). */
  async summary(
    target: RatingTarget,
    targetId: string,
    context: { readonly regionId?: string | null } = {},
  ): Promise<RatingSummary> {
    const [totals, rules] = await Promise.all([
      this.o.store.getTotals(target, targetId),
      loadRatingRules(this.o.settings, {
        regionId: context.regionId,
        ...(target === 'merchant' ? { organizationId: targetId } : {}),
      }),
    ]);
    return summarize(target, targetId, totals, rules);
  }
}
