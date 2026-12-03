CREATE TABLE "branch_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"store_id" uuid NOT NULL,
	"region_id" uuid,
	"display_name" text NOT NULL,
	"address" text,
	"landmark" text,
	"lat" double precision,
	"lon" double precision,
	"phone" text,
	"description_json" text,
	"is_listed" boolean DEFAULT true NOT NULL,
	"temporarily_closed" boolean DEFAULT false NOT NULL,
	"hours_json" text DEFAULT '{"weekly":[],"special":[]}' NOT NULL,
	"hours_updated_at_ms" bigint,
	CONSTRAINT "chk_branch_profiles_point" CHECK (("branch_profiles"."lat" IS NULL) = ("branch_profiles"."lon" IS NULL) AND ("branch_profiles"."lat" IS NULL OR ("branch_profiles"."lat" BETWEEN -90 AND 90 AND "branch_profiles"."lon" BETWEEN -180 AND 180))),
	CONSTRAINT "chk_branch_profiles_name" CHECK (length(trim("branch_profiles"."display_name")) BETWEEN 1 AND 100)
);
--> statement-breakpoint
ALTER TABLE "branch_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "business_types" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"key" text NOT NULL,
	"name_json" text NOT NULL,
	"modules_json" text NOT NULL,
	"required_documents_json" text DEFAULT '[]' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "chk_business_types_key" CHECK ("business_types"."key" ~ '^[a-z][a-z0-9_]{1,39}$')
);
--> statement-breakpoint
CREATE TABLE "merchant_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"business_type_key" text NOT NULL,
	"status" text DEFAULT 'application' NOT NULL,
	"modules_json" text NOT NULL,
	CONSTRAINT "chk_merchant_profiles_status" CHECK ("merchant_profiles"."status" IN ('application', 'approved', 'suspended'))
);
--> statement-breakpoint
ALTER TABLE "merchant_profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_branch_profiles_store" ON "branch_profiles" USING btree ("organization_id","store_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_business_types_key" ON "business_types" USING btree ("key");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_merchant_profiles_org" ON "merchant_profiles" USING btree ("organization_id");--> statement-breakpoint
CREATE POLICY "branch_profiles_tenant_isolation" ON "branch_profiles" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
CREATE POLICY "merchant_profiles_tenant_isolation" ON "merchant_profiles" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "branch_profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "branch_profiles" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "branch_profiles" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "branch_profiles" TO mezon_app;--> statement-breakpoint
ALTER TABLE "merchant_profiles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "merchant_profiles" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "merchant_profiles" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "merchant_profiles" TO mezon_app;--> statement-breakpoint
-- Business types are platform data: the runtime role only reads them. The platform panel will
-- get its own write path together with the staff roles.
ALTER TABLE "business_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "business_types" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "business_types_read" ON "business_types" AS PERMISSIVE FOR SELECT TO "mezon_app" USING (true);--> statement-breakpoint
REVOKE ALL ON TABLE "business_types" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "business_types" FROM mezon_app;--> statement-breakpoint
GRANT SELECT ON TABLE "business_types" TO mezon_app;--> statement-breakpoint
-- Starting templates. Only "shop" is needed for the pilot; the rest exist so that a new type
-- is a row, not a release.
INSERT INTO "business_types" ("id", "created_at_ms", "updated_at_ms", "key", "name_json", "modules_json", "required_documents_json") VALUES
  ('01940000-0000-7000-8000-000000000101', 1796256000000, 1796256000000, 'shop', '{"uz-Latn":"Do''kon","uz-Cyrl":"Дўкон","ru":"Магазин"}', '["goods_stock","delivery","pickup"]', '[]'),
  ('01940000-0000-7000-8000-000000000102', 1796256000000, 1796256000000, 'restaurant', '{"uz-Latn":"Restoran va oshxona","uz-Cyrl":"Ресторан ва ошхона","ru":"Ресторан и кафе"}', '["prepared_food","delivery","pickup","table_booking"]', '[]'),
  ('01940000-0000-7000-8000-000000000103', 1796256000000, 1796256000000, 'food_court', '{"uz-Latn":"Ovqat markazi","uz-Cyrl":"Овқат маркази","ru":"Фуд-корт"}', '["prepared_food","food_court","delivery","pickup"]', '[]'),
  ('01940000-0000-7000-8000-000000000104', 1796256000000, 1796256000000, 'pharmacy', '{"uz-Latn":"Dorixona","uz-Cyrl":"Дорихона","ru":"Аптека"}', '["goods_stock","pharmacy","delivery","pickup"]', '["pharmacy_licence"]'),
  ('01940000-0000-7000-8000-000000000105', 1796256000000, 1796256000000, 'barbershop', '{"uz-Latn":"Sartaroshxona","uz-Cyrl":"Сартарошхона","ru":"Парикмахерская"}', '["booking"]', '[]'),
  ('01940000-0000-7000-8000-000000000106', 1796256000000, 1796256000000, 'services', '{"uz-Latn":"Boshqa xizmatlar","uz-Cyrl":"Бошқа хизматлар","ru":"Другие услуги"}', '["booking","custom_order"]', '[]')
ON CONFLICT DO NOTHING;
