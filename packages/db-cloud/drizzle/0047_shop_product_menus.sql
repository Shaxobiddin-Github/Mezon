CREATE TABLE "cloud_shop_product_menus" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"product_id" text NOT NULL,
	"modifier_groups" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"available_from_min" integer,
	"available_to_min" integer,
	"prep_minutes" integer,
	CONSTRAINT "chk_cloud_shop_product_menus_hours" CHECK (("cloud_shop_product_menus"."available_from_min" IS NULL AND "cloud_shop_product_menus"."available_to_min" IS NULL) OR ("cloud_shop_product_menus"."available_from_min" BETWEEN 0 AND 1439 AND "cloud_shop_product_menus"."available_to_min" BETWEEN 0 AND 1440)),
	CONSTRAINT "chk_cloud_shop_product_menus_prep" CHECK ("cloud_shop_product_menus"."prep_minutes" IS NULL OR "cloud_shop_product_menus"."prep_minutes" BETWEEN 0 AND 1440)
);
--> statement-breakpoint
ALTER TABLE "cloud_shop_product_menus" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cloud_shop_order_lines" ADD COLUMN "options" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_cloud_shop_product_menus_product" ON "cloud_shop_product_menus" USING btree ("organization_id","product_id");--> statement-breakpoint
CREATE POLICY "cloud_shop_product_menus_tenant_isolation" ON "cloud_shop_product_menus" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "cloud_shop_product_menus" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_shop_product_menus" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_shop_product_menus" TO "mezon_app";
