import type {
  CourierCandidateRow,
  DispatchRow,
  DispatchStepDecision,
  OfferRow,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import type { DispatchRules, DispatchStage } from './dispatch-settings.js';
import { type GeoPoint, estimateRoadMeters, straightLineMeters } from './pricing.js';

/**
 * The ladder for one search. With few drivers online the ladder is pointless: the merchant's
 * own courier is still asked first, then everybody at once, a few times.
 */
export function buildDispatchPlan(
  rules: DispatchRules,
  onlinePlatformCouriers: number,
): DispatchStage[] {
  if (onlinePlatformCouriers >= rules.pilotBelowOnline) return [...rules.stages];
  const own = rules.stages.filter((s) => s.audience === 'own');
  const radii = rules.stages.filter((s) => s.audience === 'platform').map((s) => s.radiusM);
  const widest = radii.includes(null) ? null : Math.max(0, ...radii.map((r) => r ?? 0)) || null;
  const everybody: DispatchStage = {
    audience: 'platform',
    radiusM: widest,
    maxCouriers: null,
    mode: 'broadcast',
    windowSec: rules.pilotWindowSec,
  };
  return [...own, ...Array.from({ length: rules.pilotRounds }, () => everybody)];
}

export interface DispatchOrderFacts {
  readonly organizationId: string;
  readonly pickup: GeoPoint | null;
  readonly weightG: number | null;
  /** Length of the delivery itself, pick-up to customer. */
  readonly distanceM: number | null;
}

/**
 * Who gets the offer at a stage, nearest first; on a tie the one idle longest. A courier who
 * refused this order, carries all it can, or whose transport cannot take it is left out.
 */
export function pickCouriers(
  stage: DispatchStage,
  order: DispatchOrderFacts,
  couriers: readonly CourierCandidateRow[],
  rules: Pick<DispatchRules, 'transportLimits'>,
  roadFactorPermille: number,
  refused: ReadonlySet<string>,
): string[] {
  const ranked: { id: string; awayM: number; idleSinceMs: bigint }[] = [];
  for (const c of couriers) {
    if (refused.has(c.accountId)) continue;
    if (stage.audience === 'own') {
      if (c.employerOrganizationId !== order.organizationId) continue;
    } else if (c.employerOrganizationId !== null) {
      // Another merchant's courier is not a platform driver.
      continue;
    }
    const limit = rules.transportLimits[c.transport];
    if (c.activeOrders >= limit.maxOrders) continue;
    if (limit.maxWeightG !== null && (order.weightG ?? 0) > limit.maxWeightG) continue;
    if (limit.maxDistanceM !== null && (order.distanceM ?? 0) > limit.maxDistanceM) continue;

    let awayM = 0;
    if (order.pickup) {
      awayM = estimateRoadMeters(straightLineMeters(c, order.pickup), roadFactorPermille);
    } else if (stage.audience === 'platform') {
      // Without a pick-up point nobody can be called "near".
      continue;
    }
    if (stage.radiusM !== null && awayM > stage.radiusM) continue;
    ranked.push({ id: c.accountId, awayM, idleSinceMs: c.idleSinceMs });
  }
  ranked.sort(
    (a, b) =>
      a.awayM - b.awayM ||
      (a.idleSinceMs < b.idleSinceMs ? -1 : a.idleSinceMs > b.idleSinceMs ? 1 : 0) ||
      (a.id < b.id ? -1 : 1),
  );
  const ids = ranked.map((r) => r.id);
  return stage.maxCouriers === null ? ids : ids.slice(0, stage.maxCouriers);
}

const plus = (nowMs: UnixMs, sec: number): UnixMs =>
  unixMsFromBigInt(BigInt(nowMs) + BigInt(sec) * 1000n);

/**
 * One look at a running search: close what ran out, and either wait, make the next offer, go to
 * the next stage, or give up and hand the order to the dispatcher. Pure, so the whole ladder
 * can be tested without a clock or a database.
 */
export function stepDispatch(
  dispatch: Pick<DispatchRow, 'stageIndex' | 'stageQueueJson' | 'stageCursor'>,
  offers: readonly OfferRow[],
  plan: readonly DispatchStage[],
  candidatesFor: (stage: DispatchStage, refused: ReadonlySet<string>) => string[],
  nowMs: UnixMs,
): DispatchStepDecision {
  const now = BigInt(nowMs);
  const sent = offers.filter((o) => o.status === 'sent');
  const expireOfferIds = sent.filter((o) => o.expiresAtMs <= now).map((o) => o.id);
  const open = sent.filter((o) => o.expiresAtMs > now);
  const refused = new Set(
    offers.filter((o) => o.status === 'declined').map((o) => o.courierAccountId),
  );

  let stageIndex = dispatch.stageIndex;
  let queue =
    dispatch.stageQueueJson === null ? null : (JSON.parse(dispatch.stageQueueJson) as string[]);
  let cursor = dispatch.stageCursor;
  const keep = (nextCheckAtMs: UnixMs, sendOffers: DispatchStepDecision['sendOffers'] = []) => ({
    state: 'searching' as const,
    stageIndex,
    stageQueueJson: queue === null ? null : JSON.stringify(queue),
    stageCursor: cursor,
    nextCheckAtMs,
    expireOfferIds,
    sendOffers,
  });

  if (open.length > 0) {
    // Somebody is still thinking: come back when the earliest offer runs out.
    const earliest = open.reduce(
      (m, o) => (o.expiresAtMs < m ? o.expiresAtMs : m),
      open[0].expiresAtMs,
    );
    return keep(unixMsFromBigInt(earliest));
  }

  for (;;) {
    const stage = plan[stageIndex];
    if (!stage) {
      return {
        state: 'exhausted',
        stageIndex,
        stageQueueJson: null,
        stageCursor: 0,
        nextCheckAtMs: nowMs,
        expireOfferIds,
        sendOffers: [],
      };
    }
    const entering = queue === null;
    if (queue === null) {
      queue = candidatesFor(stage, refused);
      cursor = 0;
    }
    const expiresAtMs = plus(nowMs, stage.windowSec);
    if (stage.mode === 'broadcast') {
      if (entering && queue.length > 0) {
        cursor = queue.length;
        return keep(
          expiresAtMs,
          queue.map((courierAccountId) => ({ courierAccountId, stageIndex, expiresAtMs })),
        );
      }
    } else {
      while (cursor < queue.length && refused.has(queue[cursor])) cursor += 1;
      const next = queue[cursor];
      if (next !== undefined) {
        cursor += 1;
        return keep(expiresAtMs, [{ courierAccountId: next, stageIndex, expiresAtMs }]);
      }
    }
    // Nobody (left) at this stage: widen the circle.
    stageIndex += 1;
    queue = null;
    cursor = 0;
  }
}
