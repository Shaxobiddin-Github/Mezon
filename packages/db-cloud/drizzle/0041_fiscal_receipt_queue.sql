CREATE TABLE "fiscal_receipt_queue" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"order_id" uuid NOT NULL,
	"payment_transaction_id" uuid,
	"original_receipt_id" uuid,
	"idempotency_key" text NOT NULL,
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"payload_json" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at_ms" bigint NOT NULL,
	"lease_until_ms" bigint,
	"last_error_code" text,
	"last_error_message" text,
	"result_json" text,
	"done_at_ms" bigint,
	CONSTRAINT "chk_fiscal_receipt_queue_kind" CHECK ("fiscal_receipt_queue"."kind" IN ('sale', 'refund')),
	CONSTRAINT "chk_fiscal_receipt_queue_state" CHECK ("fiscal_receipt_queue"."state" IN ('pending', 'done', 'failed')),
	CONSTRAINT "chk_fiscal_receipt_queue_environment" CHECK ("fiscal_receipt_queue"."environment" IN ('sandbox', 'live')),
	CONSTRAINT "chk_fiscal_receipt_queue_attempts" CHECK ("fiscal_receipt_queue"."attempts" >= 0),
	CONSTRAINT "chk_fiscal_receipt_queue_refund" CHECK (("fiscal_receipt_queue"."kind" = 'refund') = ("fiscal_receipt_queue"."original_receipt_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_fiscal_receipt_queue_key" ON "fiscal_receipt_queue" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_fiscal_receipt_queue_due" ON "fiscal_receipt_queue" USING btree ("state","next_attempt_at_ms");--> statement-breakpoint
CREATE INDEX "idx_fiscal_receipt_queue_order" ON "fiscal_receipt_queue" USING btree ("organization_id","order_id");--> statement-breakpoint
-- A platform table: one worker sends the due receipts of every merchant, so the policy is open
-- to the runtime role and the store names the merchant in every merchant-facing read.
ALTER TABLE "fiscal_receipt_queue" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fiscal_receipt_queue" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "fiscal_receipt_queue_all" ON "fiscal_receipt_queue" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "fiscal_receipt_queue" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "fiscal_receipt_queue" FROM mezon_app;--> statement-breakpoint
-- A receipt is never removed: done and failed are states.
GRANT SELECT, INSERT, UPDATE ON TABLE "fiscal_receipt_queue" TO mezon_app;
