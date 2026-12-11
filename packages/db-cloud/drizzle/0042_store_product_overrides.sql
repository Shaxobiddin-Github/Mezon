CREATE TABLE "store_product_overrides" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"hlc" text NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"deleted_at_ms" bigint,
	"target_store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"sale_price" bigint,
	"is_available" boolean DEFAULT true NOT NULL,
	CONSTRAINT "chk_store_product_overrides_hlc_len" CHECK (length("store_product_overrides"."hlc") = 58),
	CONSTRAINT "chk_store_product_overrides_price_nonneg" CHECK ("store_product_overrides"."sale_price" IS NULL OR "store_product_overrides"."sale_price" >= 0)
);
--> statement-breakpoint
ALTER TABLE "store_product_overrides" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "store_product_overrides" ADD CONSTRAINT "store_product_overrides_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_product_overrides" ADD CONSTRAINT "store_product_overrides_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_store_product_overrides_product" ON "store_product_overrides" USING btree ("organization_id","target_store_id","product_id") WHERE "store_product_overrides"."variant_id" IS NULL AND "store_product_overrides"."deleted_at_ms" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_store_product_overrides_variant" ON "store_product_overrides" USING btree ("organization_id","target_store_id","variant_id") WHERE "store_product_overrides"."variant_id" IS NOT NULL AND "store_product_overrides"."deleted_at_ms" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_store_product_overrides_store" ON "store_product_overrides" USING btree ("organization_id","target_store_id") WHERE "store_product_overrides"."deleted_at_ms" IS NULL;--> statement-breakpoint
CREATE POLICY "store_product_overrides_tenant_isolation" ON "store_product_overrides" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "store_product_overrides" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "store_product_overrides" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "store_product_overrides" TO "mezon_app";
