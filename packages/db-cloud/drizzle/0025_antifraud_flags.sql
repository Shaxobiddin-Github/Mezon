CREATE TABLE "antifraud_flags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" uuid NOT NULL,
	"rule" text NOT NULL,
	"order_status" text NOT NULL,
	"customer_phone" text NOT NULL,
	"customer_account_id" uuid,
	"observed" bigint NOT NULL,
	"threshold" bigint NOT NULL,
	CONSTRAINT "chk_antifraud_flags_rule" CHECK ("antifraud_flags"."rule" ~ '^[a-z][a-z0-9_]{1,59}$')
);
--> statement-breakpoint
ALTER TABLE "antifraud_flags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_antifraud_flags_order_rule" ON "antifraud_flags" USING btree ("organization_id","order_id","rule");--> statement-breakpoint
CREATE INDEX "idx_antifraud_flags_time" ON "antifraud_flags" USING btree ("organization_id","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_antifraud_flags_phone" ON "antifraud_flags" USING btree ("organization_id","customer_phone","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_delivery_orders_phone" ON "delivery_orders" USING btree ("organization_id","customer_phone","created_at_ms");--> statement-breakpoint
CREATE POLICY "antifraud_flags_tenant_isolation" ON "antifraud_flags" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "antifraud_flags" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "antifraud_flags" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "antifraud_flags" FROM mezon_app;--> statement-breakpoint
-- The journal is unchangeable: the runtime role may add a row and read, never change or remove.
GRANT SELECT, INSERT ON TABLE "antifraud_flags" TO mezon_app;
