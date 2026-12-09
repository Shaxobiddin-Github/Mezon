CREATE TABLE "order_chat_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" uuid NOT NULL,
	"sender_kind" text NOT NULL,
	"sender_id" text,
	"body" text NOT NULL,
	CONSTRAINT "chk_order_chat_messages_sender" CHECK ("order_chat_messages"."sender_kind" IN ('customer', 'merchant', 'courier', 'operator', 'dispatcher', 'system')),
	CONSTRAINT "chk_order_chat_messages_body" CHECK (length("order_chat_messages"."body") BETWEEN 1 AND 4000)
);
--> statement-breakpoint
ALTER TABLE "order_chat_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_chat_reads" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" uuid NOT NULL,
	"reader_kind" text NOT NULL,
	"reader_id" text NOT NULL,
	"last_read_message_id" uuid NOT NULL,
	CONSTRAINT "chk_order_chat_reads_reader" CHECK ("order_chat_reads"."reader_kind" IN ('customer', 'merchant', 'courier', 'operator', 'dispatcher', 'system'))
);
--> statement-breakpoint
ALTER TABLE "order_chat_reads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "idx_order_chat_messages_order" ON "order_chat_messages" USING btree ("organization_id","order_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_order_chat_reads_reader" ON "order_chat_reads" USING btree ("organization_id","order_id","reader_kind","reader_id");--> statement-breakpoint
CREATE POLICY "order_chat_messages_tenant_isolation" ON "order_chat_messages" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
CREATE POLICY "order_chat_reads_tenant_isolation" ON "order_chat_reads" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
-- A message is unchangeable: the runtime role may add a row and read, never change or remove.
ALTER TABLE "order_chat_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "order_chat_messages" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "order_chat_messages" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "order_chat_messages" TO mezon_app;--> statement-breakpoint
ALTER TABLE "order_chat_reads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "order_chat_reads" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "order_chat_reads" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "order_chat_reads" TO mezon_app;
