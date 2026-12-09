CREATE TABLE "platform_shifts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"admin_id" text NOT NULL,
	"started_at_ms" bigint NOT NULL,
	"ended_at_ms" bigint,
	"ended_by" text,
	"break_started_at_ms" bigint,
	"break_total_ms" bigint DEFAULT 0 NOT NULL,
	"break_count" integer DEFAULT 0 NOT NULL,
	"last_activity_at_ms" bigint NOT NULL,
	"idle_marks" integer DEFAULT 0 NOT NULL,
	"idle_total_ms" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "chk_platform_shifts_ended_by" CHECK ("platform_shifts"."ended_by" IS NULL OR "platform_shifts"."ended_by" IN ('self', 'superadmin'))
);
--> statement-breakpoint
CREATE INDEX "idx_platform_shifts_started" ON "platform_shifts" USING btree ("started_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_platform_shifts_open" ON "platform_shifts" USING btree ("admin_id") WHERE "platform_shifts"."ended_at_ms" IS NULL;--> statement-breakpoint
-- Staff shifts belong to the platform panel only: the tenant runtime role never sees them, and
-- the panel's role cannot delete a shift (the timesheet is a record).
REVOKE ALL ON TABLE "platform_shifts" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_shifts" FROM mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_shifts" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "platform_shifts" TO mezon_platform;
