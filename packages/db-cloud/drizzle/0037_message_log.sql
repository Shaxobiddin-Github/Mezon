CREATE TABLE "message_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"category" text NOT NULL,
	"channel" text NOT NULL,
	"template_key" text NOT NULL,
	"locale" text NOT NULL,
	"account_id" uuid,
	"recipient_key" text NOT NULL,
	"address_hint" text DEFAULT '' NOT NULL,
	"region_id" uuid,
	"status" text NOT NULL,
	"reason" text,
	"not_before_ms" bigint,
	"idempotency_key" text,
	"provider_message_id" text,
	"error" text,
	"sent_at_ms" bigint,
	"delivered_at_ms" bigint,
	CONSTRAINT "chk_message_log_category" CHECK ("message_log"."category" IN ('security', 'transactional', 'marketing')),
	CONSTRAINT "chk_message_log_status" CHECK ("message_log"."status" IN ('pending', 'sent', 'delivered', 'failed', 'held', 'rejected'))
);
--> statement-breakpoint
CREATE INDEX "idx_message_log_recipient" ON "message_log" USING btree ("recipient_key","category","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_message_log_created" ON "message_log" USING btree ("created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_message_log_provider" ON "message_log" USING btree ("channel","provider_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_message_log_idempotency" ON "message_log" USING btree ("idempotency_key") WHERE "message_log"."idempotency_key" IS NOT NULL AND "message_log"."status" IN ('pending', 'sent', 'delivered');--> statement-breakpoint
-- The runtime role writes the log, updates the outcome of a send, and removes rows that are
-- older than the retention period (a setting).
ALTER TABLE "message_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_log" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "message_log_all" ON "message_log" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "message_log" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "message_log" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE "message_log" TO mezon_app;--> statement-breakpoint
GRANT UPDATE ("status", "reason", "error", "provider_message_id", "sent_at_ms", "delivered_at_ms", "updated_at_ms") ON TABLE "message_log" TO mezon_app;
