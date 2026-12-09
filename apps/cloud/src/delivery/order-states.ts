import type { DeliveryActorKind, DeliveryCourierKind, DeliveryOrderStatus } from '@mezon/db-cloud';

/**
 * The order life cycle (specification section 3). Nine statuses; each arrow names who may make
 * the move. A dispatcher may make any listed move by hand, with a written reason. Nothing that
 * is not listed here can happen, whoever asks.
 */
const EDGES: Record<
  DeliveryOrderStatus,
  Partial<Record<DeliveryOrderStatus, readonly DeliveryActorKind[]>>
> = {
  new: {
    accepted: ['merchant', 'system'],
    cancelled: ['customer', 'operator', 'merchant', 'system'],
  },
  // The system cancels past `new` only when no courier could be found (specification 6.2).
  accepted: { preparing: ['merchant'], cancelled: ['customer', 'operator', 'merchant', 'system'] },
  preparing: { ready: ['merchant'], cancelled: ['customer', 'operator', 'merchant', 'system'] },
  // From here the goods exist and a courier is on the way: only a dispatcher cancels by hand.
  ready: { on_the_way: ['courier', 'merchant'], cancelled: ['system'] },
  // On the road an order cannot be cancelled; a refusal at the door is "returned".
  on_the_way: { delivered: ['courier', 'merchant'], returned: ['courier', 'merchant'] },
  delivered: { closed: ['merchant'] },
  returned: { closed: ['merchant'] },
  closed: {},
  cancelled: {},
};

export const DELIVERY_ORDER_STATUSES = Object.keys(EDGES) as DeliveryOrderStatus[];

export function isFinalStatus(status: DeliveryOrderStatus): boolean {
  return Object.keys(EDGES[status]).length === 0;
}

export function nextStatuses(status: DeliveryOrderStatus): DeliveryOrderStatus[] {
  return Object.keys(EDGES[status]) as DeliveryOrderStatus[];
}

export type MoveRefusal =
  | 'TRANSITION_NOT_ALLOWED'
  | 'ACTOR_NOT_ALLOWED'
  | 'NOTE_REQUIRED'
  | 'CANCEL_REASON_REQUIRED'
  | 'CANCEL_REASON_UNKNOWN'
  | 'PREP_TIME_REQUIRED'
  | 'PREP_TIME_NOT_OFFERED'
  | 'COURIER_REQUIRED'
  | 'COURIER_MISMATCH';

export interface MoveRequest {
  readonly from: DeliveryOrderStatus;
  readonly to: DeliveryOrderStatus;
  readonly actorKind: DeliveryActorKind;
  readonly actorId: string | null;
  readonly note: string | null;
  readonly cancelReason: string | null;
  readonly prepMinutes: number | null;
  /** The courier already written on the order. */
  readonly courierAccountId: string | null;
  readonly courierKind: DeliveryCourierKind | null;
}

export interface MoveRules {
  readonly cancelReasons: readonly string[];
  readonly prepMinutesOptions: readonly number[];
}

/** Says whether a move may happen. Pure: the same answer on the server and in any test. */
export function checkMove(req: MoveRequest, rules: MoveRules): MoveRefusal | null {
  const allowed = EDGES[req.from][req.to];
  if (!allowed) return 'TRANSITION_NOT_ALLOWED';

  if (req.actorKind === 'dispatcher') {
    // A move by hand always leaves its reason in the journal.
    if (!req.note?.trim()) return 'NOTE_REQUIRED';
  } else if (!allowed.includes(req.actorKind)) {
    return 'ACTOR_NOT_ALLOWED';
  }

  if (req.to === 'cancelled') {
    if (!req.cancelReason) return 'CANCEL_REASON_REQUIRED';
    if (!rules.cancelReasons.includes(req.cancelReason)) return 'CANCEL_REASON_UNKNOWN';
  }
  if (req.to === 'preparing') {
    if (req.prepMinutes === null) return 'PREP_TIME_REQUIRED';
    if (!rules.prepMinutesOptions.includes(req.prepMinutes)) return 'PREP_TIME_NOT_OFFERED';
  }

  if (req.actorKind === 'courier') {
    // A courier moves only the order that was given to that courier.
    if (!req.courierAccountId) return 'COURIER_REQUIRED';
    if (req.courierAccountId !== req.actorId) return 'COURIER_MISMATCH';
  }
  if (req.actorKind === 'merchant' && (req.to === 'on_the_way' || req.from === 'on_the_way')) {
    // The merchant marks the road only for its own courier; a platform driver does it itself.
    if (req.courierKind === 'platform') return 'ACTOR_NOT_ALLOWED';
  }
  return null;
}
