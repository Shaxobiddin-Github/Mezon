CREATE TABLE "delivery_ratings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" uuid NOT NULL,
	"target" text NOT NULL,
	"target_id" uuid NOT NULL,
	"stars" integer NOT NULL,
	"comment" text,
	"author_account_id" uuid,
	"hidden_at_ms" bigint,
	"hidden_by" text,
	"hidden_reason" text,
	"appeal_status" text,
	"appeal_note" text,
	"appeal_by" text,
	"appeal_at_ms" bigint,
	"appeal_resolved_at_ms" bigint,
	"appeal_resolved_by" text,
	CONSTRAINT "chk_delivery_ratings_target" CHECK ("delivery_ratings"."target" IN ('merchant', 'courier')),
	CONSTRAINT "chk_delivery_ratings_stars" CHECK ("delivery_ratings"."stars" BETWEEN 1 AND 5),
	CONSTRAINT "chk_delivery_ratings_appeal" CHECK ("delivery_ratings"."appeal_status" IS NULL OR "delivery_ratings"."appeal_status" IN ('open', 'upheld', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "delivery_ratings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rating_aggregates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"target" text NOT NULL,
	"target_id" uuid NOT NULL,
	"rating_count" integer DEFAULT 0 NOT NULL,
	"stars_sum" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "chk_rating_aggregates_target" CHECK ("rating_aggregates"."target" IN ('merchant', 'courier')),
	CONSTRAINT "chk_rating_aggregates_totals" CHECK ("rating_aggregates"."rating_count" >= 0 AND "rating_aggregates"."stars_sum" BETWEEN "rating_aggregates"."rating_count" AND "rating_aggregates"."rating_count" * 5)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_delivery_ratings_order_target" ON "delivery_ratings" USING btree ("organization_id","order_id","target");--> statement-breakpoint
CREATE INDEX "idx_delivery_ratings_target" ON "delivery_ratings" USING btree ("target","target_id","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_delivery_ratings_appeal" ON "delivery_ratings" USING btree ("appeal_status","appeal_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_rating_aggregates_target" ON "rating_aggregates" USING btree ("target","target_id");--> statement-breakpoint
CREATE POLICY "delivery_ratings_tenant_isolation" ON "delivery_ratings" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
-- A rating is hidden, never removed: the runtime role has no DELETE.
ALTER TABLE "delivery_ratings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_ratings" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_ratings" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "delivery_ratings" TO mezon_app;--> statement-breakpoint
-- Totals of a merchant or a courier are platform-wide: a courier works for many merchants.
ALTER TABLE "rating_aggregates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rating_aggregates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "rating_aggregates_all" ON "rating_aggregates" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "rating_aggregates" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "rating_aggregates" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "rating_aggregates" TO mezon_app;
