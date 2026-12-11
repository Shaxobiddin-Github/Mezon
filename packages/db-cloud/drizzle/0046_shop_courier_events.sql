CREATE TABLE "cloud_shop_courier_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" text NOT NULL,
	"kind" text NOT NULL,
	"happened_at_ms" bigint NOT NULL,
	"amount_tiyin" bigint,
	"note" text,
	CONSTRAINT "chk_cloud_shop_courier_events_kind" CHECK ("cloud_shop_courier_events"."kind" IN ('picked_up', 'delivered', 'failed', 'cash_collected')),
	CONSTRAINT "chk_cloud_shop_courier_events_amount" CHECK ("cloud_shop_courier_events"."amount_tiyin" IS NULL OR "cloud_shop_courier_events"."amount_tiyin" >= 0)
);
--> statement-breakpoint
ALTER TABLE "cloud_shop_courier_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "courier_token_hash" text;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "courier_assigned_by" text;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "picked_up_at_ms" bigint;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "delivered_at_ms" bigint;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "cash_collected_tiyin" bigint;--> statement-breakpoint
CREATE INDEX "idx_cloud_shop_courier_events_order" ON "cloud_shop_courier_events" USING btree ("organization_id","order_id");--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD CONSTRAINT "chk_cloud_shop_orders_cash_collected" CHECK ("cloud_shop_orders"."cash_collected_tiyin" IS NULL OR "cloud_shop_orders"."cash_collected_tiyin" >= 0);--> statement-breakpoint
CREATE POLICY "cloud_shop_courier_events_tenant_isolation" ON "cloud_shop_courier_events" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "cloud_shop_courier_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_shop_courier_events" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "cloud_shop_courier_events" TO "mezon_app";
