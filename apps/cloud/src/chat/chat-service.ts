import type { ChatMessageRow, ChatOrderRow, ChatPartyKind, CloudChatStore } from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt, unixMsToBigInt } from '@mezon/domain';
import type { SettingsService } from '../settings/settings-service.js';
import { type ChatRules, loadChatRules } from './chat-settings.js';
import type {
  CallParty,
  MaskedCallProvider,
  MaskedCallSession,
  PartyPhoneLookup,
} from './masked-call.js';

export type ChatRefusal =
  | 'CHAT_NOT_AVAILABLE'
  | 'ORDER_NOT_FOUND'
  | 'CHAT_NOT_PARTICIPANT'
  | 'CHAT_WRITER_NOT_ALLOWED'
  | 'CHAT_CLOSED'
  | 'CHAT_MESSAGE_EMPTY'
  | 'CHAT_MESSAGE_TOO_LONG'
  | 'CHAT_RATE_LIMITED'
  | 'CHAT_MESSAGE_NOT_FOUND'
  | 'CALL_NOT_AVAILABLE'
  | 'CALL_CALLER_NOT_ALLOWED'
  | 'CALL_TARGET_UNKNOWN';

export class ChatError extends Error {
  constructor(readonly code: ChatRefusal) {
    super(code);
    this.name = 'ChatError';
  }
}

export interface ChatActor {
  readonly kind: ChatPartyKind;
  readonly id: string | null;
}

export interface ChatState {
  readonly open: boolean;
  /** When the conversation stops taking messages; null while the order is still alive. */
  readonly closesAtMs: UnixMs | null;
  readonly unread: number;
}

const MINUTE_MS = 60_000n;
const MAX_PAGE = 200;

/**
 * Says whether the actor belongs to the order's conversation. The customer and the courier must
 * be the ones written on the order; merchant staff and platform staff are already limited to
 * the organization by the caller. Pure.
 */
export function isParticipant(actor: ChatActor, order: ChatOrderRow): boolean {
  switch (actor.kind) {
    case 'customer':
      return actor.id !== null && actor.id === order.customerAccountId;
    case 'courier':
      return actor.id !== null && actor.id === order.courierAccountId;
    case 'merchant':
    case 'operator':
    case 'dispatcher':
    case 'system':
      return true;
  }
}

/**
 * When the conversation of an order stops taking messages: once the order has entered one of
 * the closing statuses, plus the grace time. Null while the order is still alive. Pure.
 */
export function chatClosesAt(
  order: Pick<ChatOrderRow, 'status' | 'statusChangedAtMs'>,
  rules: Pick<ChatRules, 'closedStatuses' | 'closeGraceMin'>,
): UnixMs | null {
  if (!rules.closedStatuses.includes(order.status)) return null;
  return unixMsFromBigInt(order.statusChangedAtMs + BigInt(rules.closeGraceMin) * MINUTE_MS);
}

export function isChatOpen(
  order: Pick<ChatOrderRow, 'status' | 'statusChangedAtMs'>,
  rules: Pick<ChatRules, 'closedStatuses' | 'closeGraceMin'>,
  nowMs: UnixMs,
): boolean {
  const closesAt = chatClosesAt(order, rules);
  return closesAt === null || unixMsToBigInt(nowMs) < unixMsToBigInt(closesAt);
}

/**
 * Conversation tied to a delivery order (specification section 15.3): one room per order for
 * the customer, the merchant, the courier and the operator. It closes together with the order.
 * Masked calling is a slot only: it works once a provider is registered and switched on.
 */
export class ChatService {
  private readonly providers: ReadonlyMap<string, MaskedCallProvider>;

  constructor(
    private readonly o: {
      readonly store: CloudChatStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
      readonly callProviders?: readonly MaskedCallProvider[];
      readonly phoneOf?: PartyPhoneLookup;
    },
  ) {
    this.providers = new Map((o.callProviders ?? []).map((p) => [p.key, p]));
  }

  /** Loads the order and the rules, and refuses anyone who is not part of the conversation. */
  private async enter(
    organizationId: UuidV7,
    orderId: string,
    actor: ChatActor,
  ): Promise<{ order: ChatOrderRow; rules: ChatRules }> {
    const order = await this.o.store.getOrder(organizationId, orderId);
    // The switch is asked before the order is named, so a closed feature tells nothing.
    const rules = await loadChatRules(this.o.settings, {
      regionId: order?.regionId,
      organizationId,
    });
    if (!rules.enabled) throw new ChatError('CHAT_NOT_AVAILABLE');
    if (!order) throw new ChatError('ORDER_NOT_FOUND');
    if (!isParticipant(actor, order)) throw new ChatError('CHAT_NOT_PARTICIPANT');
    return { order, rules };
  }

  async send(input: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly actor: ChatActor;
    readonly body: string;
  }): Promise<ChatMessageRow> {
    const { actor } = input;
    const { rules } = await this.enter(input.organizationId, input.orderId, actor);
    if (actor.kind !== 'system' && !rules.writers.includes(actor.kind)) {
      throw new ChatError('CHAT_WRITER_NOT_ALLOWED');
    }
    const body = input.body.trim();
    if (body.length === 0) throw new ChatError('CHAT_MESSAGE_EMPTY');
    if (body.length > rules.maxMessageLength) throw new ChatError('CHAT_MESSAGE_TOO_LONG');

    const nowMs = this.o.clock.nowMs();
    const result = await this.o.store.postMessage({
      organizationId: input.organizationId,
      orderId: input.orderId,
      senderKind: actor.kind,
      senderId: actor.id,
      body,
      nowMs,
      sinceMs: unixMsFromBigInt(unixMsToBigInt(nowMs) - MINUTE_MS),
      // Runs on the locked order: a message cannot land after the order has closed, and a
      // courier taken off the order while the request was on its way is refused.
      decide: (order, recentFromSender) => {
        if (!isParticipant(actor, order)) return { ok: false, code: 'CHAT_NOT_PARTICIPANT' };
        if (!isChatOpen(order, rules, nowMs)) return { ok: false, code: 'CHAT_CLOSED' };
        if (actor.kind !== 'system' && recentFromSender >= rules.maxMessagesPerMinute) {
          return { ok: false, code: 'CHAT_RATE_LIMITED' };
        }
        return { ok: true };
      },
    });
    if (!result.ok) throw new ChatError(result.code as ChatRefusal);
    return result.message;
  }

  /** History stays readable for the participants after the conversation has closed. */
  async list(input: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly actor: ChatActor;
    readonly afterId?: string | null;
    readonly limit?: number;
  }): Promise<ChatMessageRow[]> {
    await this.enter(input.organizationId, input.orderId, input.actor);
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), MAX_PAGE);
    return this.o.store.listMessages(input.organizationId, input.orderId, {
      afterId: input.afterId ?? null,
      limit,
    });
  }

  async markRead(input: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly actor: ChatActor;
    readonly lastReadMessageId: string;
  }): Promise<void> {
    const { actor } = input;
    await this.enter(input.organizationId, input.orderId, actor);
    if (actor.id === null) return;
    const found = await this.o.store.markRead({
      organizationId: input.organizationId,
      orderId: input.orderId,
      readerKind: actor.kind,
      readerId: actor.id,
      lastReadMessageId: input.lastReadMessageId,
      nowMs: this.o.clock.nowMs(),
    });
    if (!found) throw new ChatError('CHAT_MESSAGE_NOT_FOUND');
  }

  async state(input: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly actor: ChatActor;
  }): Promise<ChatState> {
    const { actor } = input;
    const { order, rules } = await this.enter(input.organizationId, input.orderId, actor);
    const unread =
      actor.id === null
        ? 0
        : await this.o.store.countUnread(input.organizationId, input.orderId, actor.kind, actor.id);
    return {
      open: isChatOpen(order, rules, this.o.clock.nowMs()),
      closesAtMs: chatClosesAt(order, rules),
      unread,
    };
  }

  /**
   * Asks the telephony provider for a masked number between two sides of an order. The real
   * numbers stay on the server. Works only while the conversation is open.
   */
  async requestCall(input: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly actor: ChatActor;
    readonly callee: 'customer' | 'courier' | 'merchant';
  }): Promise<MaskedCallSession> {
    const { actor, organizationId } = input;
    const order = await this.o.store.getOrder(organizationId, input.orderId);
    const rules = await loadChatRules(this.o.settings, {
      regionId: order?.regionId,
      organizationId,
    });
    const provider = this.providers.get(rules.callProvider);
    if (!rules.callsEnabled || !provider) throw new ChatError('CALL_NOT_AVAILABLE');
    if (!order) throw new ChatError('ORDER_NOT_FOUND');
    if (!isParticipant(actor, order)) throw new ChatError('CHAT_NOT_PARTICIPANT');
    if (!rules.callers.includes(actor.kind)) throw new ChatError('CALL_CALLER_NOT_ALLOWED');
    if (!isChatOpen(order, rules, this.o.clock.nowMs())) throw new ChatError('CHAT_CLOSED');

    const callee: CallParty =
      input.callee === 'customer'
        ? { kind: 'customer', id: order.customerAccountId }
        : input.callee === 'courier'
          ? { kind: 'courier', id: order.courierAccountId }
          : { kind: 'merchant', id: null };
    if (callee.kind === actor.kind) throw new ChatError('CALL_TARGET_UNKNOWN');
    if (callee.kind === 'courier' && callee.id === null) throw new ChatError('CALL_TARGET_UNKNOWN');

    const lookup = async (party: CallParty): Promise<string | null> => {
      // The customer's number is written on the order itself.
      if (party.kind === 'customer') return order.customerPhone;
      return this.o.phoneOf ? this.o.phoneOf(organizationId, party) : null;
    };
    const [callerPhone, calleePhone] = await Promise.all([lookup(actor), lookup(callee)]);
    if (!callerPhone || !calleePhone) throw new ChatError('CALL_TARGET_UNKNOWN');

    return provider.connect({
      organizationId,
      orderId: order.id,
      callerPhone,
      calleePhone,
      ttlSec: rules.callSessionTtlSec,
    });
  }
}
