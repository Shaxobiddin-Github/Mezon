import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pgUuidV7 } from '../columns.js';
import { cloudSchemaRegistry } from './registry-instance.js';

const PARTIES = sql.raw(`('customer', 'merchant', 'courier', 'operator', 'dispatcher', 'system')`);

/**
 * Messages of the conversation tied to one delivery order (specification section 15.3). One
 * room per order: customer, merchant, courier and operator write into it. A message is never
 * changed or removed: the runtime role may only insert and read (grants are written by hand in
 * the migration). Belongs to the merchant's organization (RLS).
 */
export const orderChatMessages = cloudSchemaRegistry.defineTable(
  { name: 'order_chat_messages', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: pgUuidV7('order_id').notNull(),
    senderKind: text('sender_kind').notNull(),
    /** Account or staff id; null for a message the system writes. */
    senderId: text('sender_id'),
    body: text('body').notNull(),
  }),
  (self) => [
    index('idx_order_chat_messages_order').on(self.organizationId, self.orderId, self.id),
    check('chk_order_chat_messages_sender', sql`${self.senderKind} IN ${PARTIES}`),
    check('chk_order_chat_messages_body', sql`length(${self.body}) BETWEEN 1 AND 4000`),
  ],
);

/** How far each participant has read a conversation: the last message it has seen. */
export const orderChatReads = cloudSchemaRegistry.defineTable(
  { name: 'order_chat_reads', tableClass: 'LOCAL', tenantScope: 'organization' },
  (common) => ({
    ...common,
    orderId: pgUuidV7('order_id').notNull(),
    readerKind: text('reader_kind').notNull(),
    readerId: text('reader_id').notNull(),
    lastReadMessageId: pgUuidV7('last_read_message_id').notNull(),
  }),
  (self) => [
    uniqueIndex('uq_order_chat_reads_reader').on(
      self.organizationId,
      self.orderId,
      self.readerKind,
      self.readerId,
    ),
    check('chk_order_chat_reads_reader', sql`${self.readerKind} IN ${PARTIES}`),
  ],
);
