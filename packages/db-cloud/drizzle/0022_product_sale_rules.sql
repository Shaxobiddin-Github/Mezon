CREATE TABLE "product_sale_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"hlc" text NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"deleted_at_ms" bigint,
	"product_id" uuid NOT NULL,
	"min_age" integer,
	"prescription_required" boolean DEFAULT false NOT NULL,
	"online_sale_allowed" boolean DEFAULT true NOT NULL,
	"delivery_allowed" boolean DEFAULT true NOT NULL,
	"qty_step" bigint,
	"min_qty" bigint,
	"approx_weight" boolean DEFAULT false NOT NULL,
	"marking_required" boolean DEFAULT false NOT NULL,
	"licence_kind" text,
	CONSTRAINT "chk_product_sale_rules_hlc_len" CHECK (length("product_sale_rules"."hlc") = 58),
	CONSTRAINT "chk_product_sale_rules_min_age" CHECK ("product_sale_rules"."min_age" IS NULL OR "product_sale_rules"."min_age" BETWEEN 1 AND 99),
	CONSTRAINT "chk_product_sale_rules_qty_step_pos" CHECK ("product_sale_rules"."qty_step" IS NULL OR "product_sale_rules"."qty_step" > 0),
	CONSTRAINT "chk_product_sale_rules_min_qty_pos" CHECK ("product_sale_rules"."min_qty" IS NULL OR "product_sale_rules"."min_qty" > 0)
);
--> statement-breakpoint
ALTER TABLE "product_sale_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_sale_rules" ADD CONSTRAINT "product_sale_rules_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_product_sale_rules_product" ON "product_sale_rules" USING btree ("organization_id","product_id") WHERE "product_sale_rules"."deleted_at_ms" IS NULL;--> statement-breakpoint
CREATE POLICY "product_sale_rules_tenant_isolation" ON "product_sale_rules" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "product_sale_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "product_sale_rules" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "product_sale_rules" TO "mezon_app";
