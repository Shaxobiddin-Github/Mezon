CREATE TABLE "payment_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"provider" text NOT NULL,
	"environment" text NOT NULL,
	"provider_transaction_id" text NOT NULL,
	"order_id" uuid NOT NULL,
	"amount_tiyin" bigint NOT NULL,
	"state" integer NOT NULL,
	"reason" integer,
	"provider_time_ms" bigint NOT NULL,
	"performed_at_ms" bigint,
	"cancelled_at_ms" bigint,
	CONSTRAINT "chk_payment_transactions_provider" CHECK ("payment_transactions"."provider" IN ('payme', 'click')),
	CONSTRAINT "chk_payment_transactions_environment" CHECK ("payment_transactions"."environment" IN ('sandbox', 'live')),
	CONSTRAINT "chk_payment_transactions_state" CHECK ("payment_transactions"."state" IN (1, 2, -1, -2)),
	CONSTRAINT "chk_payment_transactions_amount" CHECK ("payment_transactions"."amount_tiyin" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment_transactions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_payment_transactions_provider_id" ON "payment_transactions" USING btree ("organization_id","provider","environment","provider_transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_payment_transactions_one_live" ON "payment_transactions" USING btree ("organization_id","order_id") WHERE "payment_transactions"."state" IN (1, 2);--> statement-breakpoint
CREATE INDEX "idx_payment_transactions_time" ON "payment_transactions" USING btree ("organization_id","provider","environment","provider_time_ms");--> statement-breakpoint
CREATE POLICY "payment_transactions_tenant_isolation" ON "payment_transactions" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "payment_transactions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "payment_transactions" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "payment_transactions" FROM mezon_app;--> statement-breakpoint
-- A payment is never removed: a cancellation is a state, not a deleted row.
GRANT SELECT, INSERT, UPDATE ON TABLE "payment_transactions" TO mezon_app;
