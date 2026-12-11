CREATE TABLE "cloud_booking_resources" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"store_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'staff' NOT NULL,
	"capacity" integer DEFAULT 1 NOT NULL,
	"weekly_hours" jsonb DEFAULT '[[],[],[],[],[],[],[]]'::jsonb NOT NULL,
	"days_off" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "chk_cloud_booking_resources_kind" CHECK ("cloud_booking_resources"."kind" IN ('staff', 'place')),
	CONSTRAINT "chk_cloud_booking_resources_capacity" CHECK ("cloud_booking_resources"."capacity" BETWEEN 1 AND 500),
	CONSTRAINT "chk_cloud_booking_resources_name" CHECK (length(trim("cloud_booking_resources"."name")) BETWEEN 1 AND 80)
);
--> statement-breakpoint
ALTER TABLE "cloud_booking_resources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cloud_booking_services" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"name" text NOT NULL,
	"about" text,
	"duration_min" integer NOT NULL,
	"buffer_min" integer DEFAULT 0 NOT NULL,
	"price_tiyin" bigint DEFAULT 0 NOT NULL,
	"resource_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "chk_cloud_booking_services_duration" CHECK ("cloud_booking_services"."duration_min" BETWEEN 5 AND 1440),
	CONSTRAINT "chk_cloud_booking_services_buffer" CHECK ("cloud_booking_services"."buffer_min" BETWEEN 0 AND 600),
	CONSTRAINT "chk_cloud_booking_services_price" CHECK ("cloud_booking_services"."price_tiyin" >= 0),
	CONSTRAINT "chk_cloud_booking_services_name" CHECK (length(trim("cloud_booking_services"."name")) BETWEEN 1 AND 80)
);
--> statement-breakpoint
ALTER TABLE "cloud_booking_services" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cloud_bookings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"store_id" text NOT NULL,
	"booking_no" integer NOT NULL,
	"service_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"service_name" text NOT NULL,
	"resource_name" text NOT NULL,
	"starts_at_ms" bigint NOT NULL,
	"ends_at_ms" bigint NOT NULL,
	"busy_until_ms" bigint NOT NULL,
	"customer_name" text NOT NULL,
	"customer_phone" text NOT NULL,
	"note" text,
	"status" text NOT NULL,
	"price_tiyin" bigint NOT NULL,
	"channel" text DEFAULT 'online' NOT NULL,
	"access_token_hash" text NOT NULL,
	CONSTRAINT "chk_cloud_bookings_status" CHECK ("cloud_bookings"."status" IN ('new', 'confirmed', 'done', 'no_show', 'cancelled')),
	CONSTRAINT "chk_cloud_bookings_channel" CHECK ("cloud_bookings"."channel" IN ('online', 'cabinet')),
	CONSTRAINT "chk_cloud_bookings_times" CHECK ("cloud_bookings"."ends_at_ms" > "cloud_bookings"."starts_at_ms" AND "cloud_bookings"."busy_until_ms" >= "cloud_bookings"."ends_at_ms"),
	CONSTRAINT "chk_cloud_bookings_price" CHECK ("cloud_bookings"."price_tiyin" >= 0),
	CONSTRAINT "chk_cloud_bookings_phone" CHECK ("cloud_bookings"."customer_phone" ~ '^\+?[0-9]{9,15}$')
);
--> statement-breakpoint
ALTER TABLE "cloud_bookings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "idx_cloud_booking_resources_store" ON "cloud_booking_resources" USING btree ("organization_id","store_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_cloud_bookings_no" ON "cloud_bookings" USING btree ("organization_id","booking_no");--> statement-breakpoint
CREATE INDEX "idx_cloud_bookings_resource" ON "cloud_bookings" USING btree ("organization_id","resource_id","starts_at_ms");--> statement-breakpoint
CREATE INDEX "idx_cloud_bookings_starts" ON "cloud_bookings" USING btree ("organization_id","starts_at_ms");--> statement-breakpoint
CREATE POLICY "cloud_booking_resources_tenant_isolation" ON "cloud_booking_resources" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
CREATE POLICY "cloud_booking_services_tenant_isolation" ON "cloud_booking_services" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
CREATE POLICY "cloud_bookings_tenant_isolation" ON "cloud_bookings" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "cloud_booking_resources" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_booking_resources" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_booking_resources" TO "mezon_app";--> statement-breakpoint
ALTER TABLE "cloud_booking_services" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_booking_services" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_booking_services" TO "mezon_app";--> statement-breakpoint
ALTER TABLE "cloud_bookings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_bookings" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_bookings" TO "mezon_app";
