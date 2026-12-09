import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';
import type { DeliveryActorKind, DeliveryOrderStatus } from './delivery-store.js';

/** Who may write into an order conversation: the same sides that move the order. */
export type ChatPartyKind = DeliveryActorKind;

/** What the conversation needs to know about its order. */
export interface ChatOrderRow {
  readonly id: string;
  readonly regionId: string | null;
  readonly status: DeliveryOrderStatus;
  readonly statusChangedAtMs: bigint;
  readonly customerAccountId: string | null;
  readonly customerPhone: string;
  readonly courierAccountId: string | null;
}

export interface ChatMessageRow {
  readonly id: string;
  readonly orderId: string;
  readonly senderKind: ChatPartyKind;
  readonly senderId: string | null;
  readonly body: string;
  readonly createdAtMs: bigint;
}

export type ChatPostDecision =
  { readonly ok: true } | { readonly ok: false; readonly code: string };

export type ChatPostResult =
  | { readonly ok: true; readonly message: ChatMessageRow }
  | { readonly ok: false; readonly code: string };

interface OrderSqlRow {
  id: string;
  region_id: string | null;
  status: DeliveryOrderStatus;
  status_changed_at_ms: string;
  customer_account_id: string | null;
  customer_phone: string;
  courier_account_id: string | null;
}

interface MessageSqlRow {
  id: string;
  order_id: string;
  sender_kind: ChatPartyKind;
  sender_id: string | null;
  body: string;
  created_at_ms: string;
}

const ORDER_COLUMNS =
  'id, region_id, status, status_changed_at_ms, customer_account_id, customer_phone, courier_account_id';
const MESSAGE_COLUMNS = 'id, order_id, sender_kind, sender_id, body, created_at_ms';

function toOrder(r: OrderSqlRow): ChatOrderRow {
  return {
    id: r.id,
    regionId: r.region_id,
    status: r.status,
    statusChangedAtMs: BigInt(r.status_changed_at_ms),
    customerAccountId: r.customer_account_id,
    customerPhone: r.customer_phone,
    courierAccountId: r.courier_account_id,
  };
}

function toMessage(r: MessageSqlRow): ChatMessageRow {
  return {
    id: r.id,
    orderId: r.order_id,
    senderKind: r.sender_kind,
    senderId: r.sender_id,
    body: r.body,
    createdAtMs: BigInt(r.created_at_ms),
  };
}

/**
 * Storage of order conversations. Everything runs under `withPgTenantContext`, so one
 * organization never reads or writes another's conversation (RLS).
 */
export class CloudChatStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async getOrder(organizationId: UuidV7, orderId: string): Promise<ChatOrderRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<OrderSqlRow>(
        `SELECT ${ORDER_COLUMNS} FROM delivery_orders WHERE organization_id = $1 AND id = $2::uuid`,
        [organizationId, orderId],
      );
      return res.rows[0] ? toOrder(res.rows[0]) : null;
    });
  }

  /**
   * Adds a message. The order row is locked against a status change first and `decide` sees the
   * locked state, so a message cannot slip in after the order (and its conversation) has closed.
   * `recentFromSender` is how many messages the sender wrote to this order since `sinceMs`.
   */
  async postMessage(params: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly senderKind: ChatPartyKind;
    readonly senderId: string | null;
    readonly body: string;
    readonly nowMs: UnixMs;
    readonly sinceMs: UnixMs;
    readonly decide: (order: ChatOrderRow, recentFromSender: number) => ChatPostDecision;
  }): Promise<ChatPostResult> {
    const { organizationId, orderId } = params;
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const found = await client.query<OrderSqlRow>(
        `SELECT ${ORDER_COLUMNS} FROM delivery_orders
          WHERE organization_id = $1 AND id = $2::uuid FOR SHARE`,
        [organizationId, orderId],
      );
      if (!found.rows[0]) return { ok: false, code: 'ORDER_NOT_FOUND' };
      const recent = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM order_chat_messages
          WHERE organization_id = $1 AND order_id = $2::uuid AND sender_kind = $3
            AND sender_id IS NOT DISTINCT FROM $4 AND created_at_ms > $5`,
        [organizationId, orderId, params.senderKind, params.senderId, params.sinceMs],
      );
      const decision = params.decide(toOrder(found.rows[0]), Number(recent.rows[0]?.n ?? 0));
      if (!decision.ok) return { ok: false, code: decision.code };
      const inserted = await client.query<MessageSqlRow>(
        `INSERT INTO order_chat_messages (id, organization_id, created_at_ms, updated_at_ms,
                order_id, sender_kind, sender_id, body)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7)
         RETURNING ${MESSAGE_COLUMNS}`,
        [
          this.nextId(),
          organizationId,
          params.nowMs,
          orderId,
          params.senderKind,
          params.senderId,
          params.body,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('order_chat_messages insert returned no row');
      return { ok: true, message: toMessage(row) };
    });
  }

  /** Messages in the order they were written; `afterId` continues from the last one seen. */
  async listMessages(
    organizationId: UuidV7,
    orderId: string,
    page: { readonly afterId: string | null; readonly limit: number },
  ): Promise<ChatMessageRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<MessageSqlRow>(
        `SELECT ${MESSAGE_COLUMNS} FROM order_chat_messages
          WHERE organization_id = $1 AND order_id = $2::uuid
            AND ($3::uuid IS NULL OR id > $3::uuid)
          ORDER BY id
          LIMIT $4`,
        [organizationId, orderId, page.afterId, page.limit],
      );
      return res.rows.map(toMessage);
    });
  }

  /** Remembers the last message a participant has seen. The mark only moves forward. */
  async markRead(params: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly readerKind: ChatPartyKind;
    readonly readerId: string;
    readonly lastReadMessageId: string;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    const p = params;
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const exists = await client.query(
        `SELECT 1 FROM order_chat_messages
          WHERE organization_id = $1 AND order_id = $2::uuid AND id = $3::uuid`,
        [p.organizationId, p.orderId, p.lastReadMessageId],
      );
      if (exists.rowCount === 0) return false;
      await client.query(
        `INSERT INTO order_chat_reads (id, organization_id, created_at_ms, updated_at_ms,
                order_id, reader_kind, reader_id, last_read_message_id)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7)
         ON CONFLICT (organization_id, order_id, reader_kind, reader_id)
         DO UPDATE SET last_read_message_id = EXCLUDED.last_read_message_id,
                       updated_at_ms = EXCLUDED.updated_at_ms
         WHERE order_chat_reads.last_read_message_id < EXCLUDED.last_read_message_id`,
        [
          this.nextId(),
          p.organizationId,
          p.nowMs,
          p.orderId,
          p.readerKind,
          p.readerId,
          p.lastReadMessageId,
        ],
      );
      return true;
    });
  }

  /** Messages others wrote after the participant's read mark. */
  async countUnread(
    organizationId: UuidV7,
    orderId: string,
    readerKind: ChatPartyKind,
    readerId: string,
  ): Promise<number> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM order_chat_messages m
          WHERE m.organization_id = $1 AND m.order_id = $2::uuid
            AND NOT (m.sender_kind = $3 AND m.sender_id IS NOT DISTINCT FROM $4)
            AND m.id > COALESCE(
              (SELECT r.last_read_message_id FROM order_chat_reads r
                WHERE r.organization_id = $1 AND r.order_id = $2::uuid
                  AND r.reader_kind = $3 AND r.reader_id = $4),
              '00000000-0000-0000-0000-000000000000'::uuid)`,
        [organizationId, orderId, readerKind, readerId],
      );
      return Number(res.rows[0]?.n ?? 0);
    });
  }
}
