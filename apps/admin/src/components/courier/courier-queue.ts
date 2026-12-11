import type {
  ShopCourierEventDto,
  ShopCourierEventKindDto,
  ShopCourierOrderResponseDto,
} from '@mezon/contracts';

/** The phone's saved state for one courier link: the last order view and unsent steps. */
export interface CourierState {
  readonly view: ShopCourierOrderResponseDto | null;
  readonly queue: readonly ShopCourierEventDto[];
}

export const EMPTY_COURIER_STATE: CourierState = { view: null, queue: [] };

/** A UUID v7 made on the phone (time-ordered), so the server stores a step once. */
export function uuidV7(nowMs: number, random: (n: number) => Uint8Array): string {
  const b = random(16);
  let ts = nowMs;
  for (let i = 5; i >= 0; i -= 1) {
    b[i] = ts % 256;
    ts = Math.floor(ts / 256);
  }
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function addStep(
  state: CourierState,
  step: {
    readonly id: string;
    readonly kind: ShopCourierEventKindDto;
    readonly atMs: number;
    readonly amount?: string;
    readonly note?: string;
  },
): CourierState {
  const e: ShopCourierEventDto = {
    id: step.id,
    kind: step.kind,
    happenedAtMs: String(step.atMs),
    ...(step.amount !== undefined ? { amount: step.amount } : {}),
    ...(step.note !== undefined && step.note.trim() !== '' ? { note: step.note.trim() } : {}),
  };
  return { ...state, queue: [...state.queue, e] };
}

/** Which steps are done, counting the server's and the ones still waiting on the phone. */
export function doneKinds(state: CourierState): ReadonlySet<ShopCourierEventKindDto> {
  return new Set([
    ...(state.view?.events ?? []).map((e) => e.kind),
    ...state.queue.map((e) => e.kind),
  ]);
}

export type SendResult =
  | { readonly kind: 'sent'; readonly state: CourierState }
  | { readonly kind: 'offline'; readonly state: CourierState }
  | { readonly kind: 'gone'; readonly state: CourierState };

/**
 * Sends the waiting steps. Network failure or a server error keeps them for the next try; the
 * server stores each step once by its id, so sending the same batch again is harmless. A 404
 * means the link no longer works (another courier was given the order).
 */
export async function sendQueue(
  state: CourierState,
  url: string,
  fetchFn: typeof fetch,
): Promise<SendResult> {
  if (state.queue.length === 0) return { kind: 'sent', state };
  const batch = state.queue.slice(0, 50);
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events: batch }),
    });
  } catch {
    return { kind: 'offline', state };
  }
  if (res.status === 404) return { kind: 'gone', state };
  if (res.status === 400) {
    // A step the server can never take (should not happen): drop it so the rest can go.
    return { kind: 'sent', state: { ...state, queue: state.queue.slice(batch.length) } };
  }
  if (!res.ok) return { kind: 'offline', state };
  const view = (await res.json()) as ShopCourierOrderResponseDto;
  const sent = new Set(batch.map((e) => e.id));
  return {
    kind: 'sent',
    state: { view, queue: state.queue.filter((e) => !sent.has(e.id)) },
  };
}
