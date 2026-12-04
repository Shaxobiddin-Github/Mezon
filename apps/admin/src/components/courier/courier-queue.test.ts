import { describe, expect, it } from 'vitest';
import { EMPTY_COURIER_STATE, addStep, doneKinds, sendQueue, uuidV7 } from './courier-queue.js';

const bytes = (n: number) => new Uint8Array(n).fill(0xab);
const view = (kinds: string[]) => ({
  order: { id: 'o' },
  shopTitle: 'Non uyi',
  shopPhone: null,
  events: kinds.map((kind, i) => ({
    id: String(i),
    kind,
    happenedAtMs: '1',
    amount: null,
    note: null,
  })),
});

describe('courier page queue (stage 4: works without internet)', () => {
  it('makes a v7 id that keeps the time', () => {
    const id = uuidV7(0x0123456789ab, bytes);
    expect(id).toMatch(/^01234567-89ab-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('keeps steps while offline and sends them later, once', async () => {
    let state = addStep(EMPTY_COURIER_STATE, { id: 'a', kind: 'picked_up', atMs: 10 });
    state = addStep(state, { id: 'b', kind: 'delivered', atMs: 20, note: '  ' });
    expect([...doneKinds(state)]).toEqual(['picked_up', 'delivered']);
    expect(state.queue[1]).toEqual({ id: 'b', kind: 'delivered', happenedAtMs: '20' });

    const down = (() => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch;
    const off = await sendQueue(state, '/x', down);
    expect(off.kind).toBe('offline');
    expect(off.state.queue).toHaveLength(2);

    let body = '';
    const up = ((_u: string, init: RequestInit) => {
      body = init.body as string;
      return Promise.resolve(new Response(JSON.stringify(view(['picked_up', 'delivered']))));
    }) as unknown as typeof fetch;
    const sent = await sendQueue(off.state, '/x', up);
    expect(sent.kind).toBe('sent');
    expect(sent.state.queue).toEqual([]);
    expect(JSON.parse(body)).toEqual({ events: state.queue });
    expect([...doneKinds(sent.state)]).toEqual(['picked_up', 'delivered']);
  });

  it('a link given to another courier says so', async () => {
    const state = addStep(EMPTY_COURIER_STATE, { id: 'a', kind: 'picked_up', atMs: 1 });
    const gone = (() =>
      Promise.resolve(new Response('{}', { status: 404 }))) as unknown as typeof fetch;
    expect((await sendQueue(state, '/x', gone)).kind).toBe('gone');
  });
});
