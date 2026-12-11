ALTER TABLE "business_types" ADD COLUMN "settings_preset_json" text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "business_types" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Stage 10: the platform panel edits business types (templates); the cabinet only reads them.
CREATE POLICY "business_types_platform_admin" ON "business_types" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "business_types" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "business_types" TO mezon_platform;--> statement-breakpoint
-- Modules built since phase 0 join the templates they belong to, with sensible starting settings.
UPDATE "business_types" SET "modules_json" = '["goods_stock","weight_goods","delivery","pickup","own_couriers"]', "sort_order" = 10 WHERE "key" = 'shop' AND "modules_json" = '["goods_stock","delivery","pickup"]';--> statement-breakpoint
UPDATE "business_types" SET "modules_json" = '["prepared_food","kitchen","delivery","pickup","own_couriers","table_booking"]', "settings_preset_json" = '{"shop.kitchen.show_new":true}', "sort_order" = 20 WHERE "key" = 'restaurant' AND "modules_json" = '["prepared_food","delivery","pickup","table_booking"]';--> statement-breakpoint
UPDATE "business_types" SET "modules_json" = '["prepared_food","kitchen","food_court","delivery","pickup"]', "settings_preset_json" = '{"shop.kitchen.show_new":true}', "sort_order" = 30 WHERE "key" = 'food_court' AND "modules_json" = '["prepared_food","food_court","delivery","pickup"]';--> statement-breakpoint
UPDATE "business_types" SET "modules_json" = '["goods_stock","pharmacy","licensed_goods","delivery","pickup"]', "sort_order" = 40 WHERE "key" = 'pharmacy' AND "modules_json" = '["goods_stock","pharmacy","delivery","pickup"]';--> statement-breakpoint
UPDATE "business_types" SET "settings_preset_json" = '{"booking.online_enabled":true}', "sort_order" = 50 WHERE "key" = 'barbershop';--> statement-breakpoint
UPDATE "business_types" SET "settings_preset_json" = '{"booking.online_enabled":true}', "sort_order" = 60 WHERE "key" = 'services';--> statement-breakpoint
INSERT INTO "business_types" ("id", "created_at_ms", "updated_at_ms", "key", "name_json", "modules_json", "required_documents_json", "settings_preset_json", "sort_order") VALUES
  ('01940000-0000-7000-8000-000000000107', 1796256000000, 1796256000000, 'wholesale', '{"uz-Latn":"Ulgurji savdo","uz-Cyrl":"Улгуржи савдо","ru":"Оптовая торговля"}', '["goods_stock","weight_goods","b2b","delivery","pickup","own_couriers"]', '[]', '{"b2b.enabled":true}', 70)
ON CONFLICT DO NOTHING;
