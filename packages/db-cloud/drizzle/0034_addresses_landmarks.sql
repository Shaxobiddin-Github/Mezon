CREATE TABLE "customer_addresses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"label" text,
	"region_id" uuid,
	"address_text" text NOT NULL,
	"landmark_id" uuid,
	"landmark_text" text,
	"entrance" text,
	"floor" text,
	"apartment" text,
	"courier_note" text,
	"lat" double precision,
	"lon" double precision,
	"is_default" boolean DEFAULT false NOT NULL,
	"last_used_at_ms" bigint,
	"archived_at_ms" bigint,
	CONSTRAINT "chk_customer_addresses_point" CHECK (("customer_addresses"."lat" IS NULL) = ("customer_addresses"."lon" IS NULL) AND ("customer_addresses"."lat" IS NULL OR ("customer_addresses"."lat" BETWEEN -90 AND 90 AND "customer_addresses"."lon" BETWEEN -180 AND 180))),
	CONSTRAINT "chk_customer_addresses_text" CHECK (length(trim("customer_addresses"."address_text")) BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "region_landmarks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"region_id" uuid NOT NULL,
	"name_json" text NOT NULL,
	"aliases_json" text DEFAULT '[]' NOT NULL,
	"search_text" text NOT NULL,
	"kind" text DEFAULT 'other' NOT NULL,
	"lat" double precision,
	"lon" double precision,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_account_id" uuid,
	"reviewed_by_account_id" uuid,
	"reviewed_at_ms" bigint,
	CONSTRAINT "chk_region_landmarks_status" CHECK ("region_landmarks"."status" IN ('active', 'proposed', 'hidden')),
	CONSTRAINT "chk_region_landmarks_kind" CHECK ("region_landmarks"."kind" ~ '^[a-z][a-z0-9_]{1,39}$'),
	CONSTRAINT "chk_region_landmarks_search" CHECK (length("region_landmarks"."search_text") BETWEEN 1 AND 2000),
	CONSTRAINT "chk_region_landmarks_point" CHECK (("region_landmarks"."lat" IS NULL) = ("region_landmarks"."lon" IS NULL) AND ("region_landmarks"."lat" IS NULL OR ("region_landmarks"."lat" BETWEEN -90 AND 90 AND "region_landmarks"."lon" BETWEEN -180 AND 180)))
);
--> statement-breakpoint
CREATE INDEX "idx_customer_addresses_account" ON "customer_addresses" USING btree ("account_id","archived_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_customer_addresses_default" ON "customer_addresses" USING btree ("account_id") WHERE "customer_addresses"."is_default" AND "customer_addresses"."archived_at_ms" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_region_landmarks_region" ON "region_landmarks" USING btree ("region_id","status");--> statement-breakpoint
-- A saved address belongs to a person: the runtime role sees it only inside the account context,
-- like the other account tables. No DELETE: an address is archived, an old order may point at it.
ALTER TABLE "customer_addresses" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_addresses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "customer_addresses_account_isolation" ON "customer_addresses" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
REVOKE ALL ON TABLE "customer_addresses" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "customer_addresses" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "customer_addresses" TO mezon_app;--> statement-breakpoint
-- Landmarks are shared platform data: everybody reads them, the API decides who may write
-- (platform staff, or a customer's proposal where proposals are switched on).
ALTER TABLE "region_landmarks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "region_landmarks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "region_landmarks_all" ON "region_landmarks" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "region_landmarks" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "region_landmarks" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "region_landmarks" TO mezon_app;--> statement-breakpoint
-- The platform panel manages the same list through its own role.
CREATE POLICY "region_landmarks_platform_admin" ON "region_landmarks" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "region_landmarks" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "region_landmarks" TO mezon_platform;
