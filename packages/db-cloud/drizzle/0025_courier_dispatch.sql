CREATE TABLE "courier_presence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"employer_organization_id" uuid,
	"status" text DEFAULT 'offline' NOT NULL,
	"transport" text DEFAULT 'car' NOT NULL,
	"lat" double precision,
	"lon" double precision,
	"location_at_ms" bigint,
	"idle_since_ms" bigint NOT NULL,
	CONSTRAINT "chk_courier_presence_status" CHECK ("courier_presence"."status" IN ('online', 'resting', 'offline')),
	CONSTRAINT "chk_courier_presence_transport" CHECK ("courier_presence"."transport" IN ('foot', 'bike', 'car')),
	CONSTRAINT "chk_courier_presence_point" CHECK (("courier_presence"."lat" IS NULL) = ("courier_presence"."lon" IS NULL) AND ("courier_presence"."lat" IS NULL OR ("courier_presence"."lat" BETWEEN -90 AND 90 AND "courier_presence"."lon" BETWEEN -180 AND 180)))
);
--> statement-breakpoint
CREATE TABLE "delivery_dispatches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" uuid NOT NULL,
	"order_organization_id" uuid NOT NULL,
	"state" text DEFAULT 'searching' NOT NULL,
	"plan_json" text NOT NULL,
	"stage_index" integer DEFAULT 0 NOT NULL,
	"stage_queue_json" text,
	"stage_cursor" integer DEFAULT 0 NOT NULL,
	"started_at_ms" bigint NOT NULL,
	"next_check_at_ms" bigint NOT NULL,
	"assigned_courier_account_id" uuid,
	"ended_at_ms" bigint,
	CONSTRAINT "chk_delivery_dispatches_state" CHECK ("delivery_dispatches"."state" IN ('searching', 'assigned', 'exhausted', 'finished', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "delivery_offers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"courier_account_id" uuid NOT NULL,
	"stage_index" integer NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"sent_at_ms" bigint NOT NULL,
	"expires_at_ms" bigint NOT NULL,
	"responded_at_ms" bigint,
	CONSTRAINT "chk_delivery_offers_status" CHECK ("delivery_offers"."status" IN ('sent', 'accepted', 'declined', 'expired', 'superseded'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_courier_presence_account" ON "courier_presence" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "idx_courier_presence_status" ON "courier_presence" USING btree ("status","location_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_delivery_dispatches_order" ON "delivery_dispatches" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_delivery_dispatches_due" ON "delivery_dispatches" USING btree ("state","next_check_at_ms");--> statement-breakpoint
CREATE INDEX "idx_delivery_dispatches_courier" ON "delivery_dispatches" USING btree ("assigned_courier_account_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_delivery_offers_once" ON "delivery_offers" USING btree ("dispatch_id","courier_account_id","stage_index");--> statement-breakpoint
CREATE INDEX "idx_delivery_offers_courier" ON "delivery_offers" USING btree ("courier_account_id","status","expires_at_ms");--> statement-breakpoint
-- Platform tables: a driver serves many merchants, so these rows belong to no tenant. The
-- runtime role works with them through the dispatch code only; nothing is ever deleted.
ALTER TABLE "courier_presence" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "courier_presence" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "courier_presence_all" ON "courier_presence" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "courier_presence" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "courier_presence" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "courier_presence" TO mezon_app;--> statement-breakpoint
ALTER TABLE "delivery_dispatches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_dispatches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "delivery_dispatches_all" ON "delivery_dispatches" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_dispatches" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_dispatches" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "delivery_dispatches" TO mezon_app;--> statement-breakpoint
ALTER TABLE "delivery_offers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "delivery_offers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "delivery_offers_all" ON "delivery_offers" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_offers" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_offers" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "delivery_offers" TO mezon_app;
