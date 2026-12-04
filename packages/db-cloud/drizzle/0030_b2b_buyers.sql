CREATE TABLE "cloud_b2b_buyers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"customer_id" text NOT NULL,
	"company_name" text NOT NULL,
	"tin" text,
	"discount_bp" integer DEFAULT 0 NOT NULL,
	"credit_allowed" boolean DEFAULT false NOT NULL,
	"access_token_hash" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"note" text,
	CONSTRAINT "chk_cloud_b2b_buyers_discount" CHECK ("cloud_b2b_buyers"."discount_bp" BETWEEN 0 AND 9000),
	CONSTRAINT "chk_cloud_b2b_buyers_company" CHECK (length(trim("cloud_b2b_buyers"."company_name")) BETWEEN 1 AND 120)
);
--> statement-breakpoint
ALTER TABLE "cloud_b2b_buyers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" DROP CONSTRAINT "chk_cloud_shop_orders_payment_method";--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "b2b_buyer_id" text;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "customer_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_cloud_b2b_buyers_customer" ON "cloud_b2b_buyers" USING btree ("organization_id","customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_cloud_b2b_buyers_token" ON "cloud_b2b_buyers" USING btree ("access_token_hash");--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD CONSTRAINT "chk_cloud_shop_orders_payment_method" CHECK ("cloud_shop_orders"."payment_method" IN ('cash', 'card', 'transfer', 'credit'));--> statement-breakpoint
CREATE POLICY "cloud_b2b_buyers_tenant_isolation" ON "cloud_b2b_buyers" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "cloud_b2b_buyers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_b2b_buyers" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_b2b_buyers" TO "mezon_app";
