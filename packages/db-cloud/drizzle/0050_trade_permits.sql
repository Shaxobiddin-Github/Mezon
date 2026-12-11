CREATE TABLE "cloud_trade_permits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"kind" text NOT NULL,
	"number" text NOT NULL,
	"issued_by" text,
	"store_id" text,
	"valid_from_ms" bigint NOT NULL,
	"valid_until_ms" bigint,
	"note" text,
	"is_revoked" boolean DEFAULT false NOT NULL,
	CONSTRAINT "chk_cloud_trade_permits_kind" CHECK ("cloud_trade_permits"."kind" ~ '^[a-z0-9_]{1,40}$'),
	CONSTRAINT "chk_cloud_trade_permits_number" CHECK (length(trim("cloud_trade_permits"."number")) BETWEEN 1 AND 80),
	CONSTRAINT "chk_cloud_trade_permits_range" CHECK ("cloud_trade_permits"."valid_until_ms" IS NULL OR "cloud_trade_permits"."valid_until_ms" > "cloud_trade_permits"."valid_from_ms")
);
--> statement-breakpoint
ALTER TABLE "cloud_trade_permits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cloud_shop_courier_events" DROP CONSTRAINT "chk_cloud_shop_courier_events_kind";--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "min_age" integer;--> statement-breakpoint
CREATE INDEX "idx_cloud_trade_permits_kind" ON "cloud_trade_permits" USING btree ("organization_id","kind");--> statement-breakpoint
ALTER TABLE "cloud_shop_courier_events" ADD CONSTRAINT "chk_cloud_shop_courier_events_kind" CHECK ("cloud_shop_courier_events"."kind" IN ('picked_up', 'delivered', 'failed', 'cash_collected', 'age_checked'));--> statement-breakpoint
CREATE POLICY "cloud_trade_permits_tenant_isolation" ON "cloud_trade_permits" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "cloud_trade_permits" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_trade_permits" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_trade_permits" TO "mezon_app";
