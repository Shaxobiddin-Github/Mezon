CREATE TABLE "platform_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"name" text NOT NULL,
	"occurred_at_ms" bigint NOT NULL,
	"account_id" uuid,
	"event_organization_id" uuid,
	"region_id" uuid,
	"source" text DEFAULT 'server' NOT NULL,
	"props_json" text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_platform_events_name_time" ON "platform_events" USING btree ("name","occurred_at_ms");--> statement-breakpoint
CREATE INDEX "idx_platform_events_org_time" ON "platform_events" USING btree ("event_organization_id","occurred_at_ms");--> statement-breakpoint
CREATE INDEX "idx_platform_events_account_time" ON "platform_events" USING btree ("account_id","occurred_at_ms");--> statement-breakpoint
-- Append-only for the runtime role, except removing rows that are older than the retention
-- period (a setting).
ALTER TABLE "platform_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "platform_events_all" ON "platform_events" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "platform_events" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_events" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE "platform_events" TO mezon_app;
