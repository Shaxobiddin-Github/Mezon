CREATE TABLE "driver_application_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"application_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"actor_name" text NOT NULL,
	"reason_code" text,
	"reason_text" text,
	"document_id" uuid,
	CONSTRAINT "chk_driver_application_events_actor" CHECK ("driver_application_events"."actor_kind" IN ('driver', 'staff'))
);
--> statement-breakpoint
CREATE TABLE "driver_applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"transport" text NOT NULL,
	"region_id" uuid,
	"full_name" text NOT NULL,
	"birth_date" text,
	"pinfl" text,
	"details_json" text DEFAULT '{}' NOT NULL,
	"submit_count" integer DEFAULT 0 NOT NULL,
	"submitted_at_ms" bigint,
	"decided_at_ms" bigint,
	"decided_by" text,
	"reason_code" text,
	"reason_text" text,
	CONSTRAINT "chk_driver_applications_status" CHECK ("driver_applications"."status" IN ('draft', 'submitted', 'approved', 'rejected', 'blocked')),
	CONSTRAINT "chk_driver_applications_transport" CHECK ("driver_applications"."transport" IN ('foot', 'bicycle', 'scooter', 'car', 'taxi')),
	CONSTRAINT "chk_driver_applications_pinfl" CHECK ("driver_applications"."pinfl" IS NULL OR "driver_applications"."pinfl" ~ '^[0-9]{14}$'),
	CONSTRAINT "chk_driver_applications_name" CHECK (length(trim("driver_applications"."full_name")) BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE "driver_document_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"content_sealed" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "driver_documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"application_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'uploaded' NOT NULL,
	"document_number" text,
	"issued_on" text,
	"expires_on" text,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"reviewed_at_ms" bigint,
	"reviewed_by" text,
	"reject_reason" text,
	"superseded_at_ms" bigint,
	CONSTRAINT "chk_driver_documents_status" CHECK ("driver_documents"."status" IN ('uploaded', 'accepted', 'rejected')),
	CONSTRAINT "chk_driver_documents_kind" CHECK ("driver_documents"."kind" ~ '^[a-z][a-z0-9_]{1,39}$')
);
--> statement-breakpoint
CREATE INDEX "idx_driver_application_events_application" ON "driver_application_events" USING btree ("application_id","created_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_driver_applications_account" ON "driver_applications" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "idx_driver_applications_status" ON "driver_applications" USING btree ("status","updated_at_ms");--> statement-breakpoint
CREATE INDEX "idx_driver_applications_pinfl" ON "driver_applications" USING btree ("pinfl");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_driver_documents_current" ON "driver_documents" USING btree ("application_id","kind") WHERE "driver_documents"."superseded_at_ms" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_driver_documents_account" ON "driver_documents" USING btree ("account_id");--> statement-breakpoint
-- Hand-written part. A driver is a person, so the rows are isolated by account, the same way
-- as the identity tables: mezon_app reaches them only inside an account context.
ALTER TABLE "driver_applications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "driver_applications" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "driver_documents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "driver_documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "driver_document_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "driver_document_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "driver_application_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "driver_application_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "driver_applications_account_isolation" ON "driver_applications" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "driver_documents_account_isolation" ON "driver_documents" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "driver_document_files_account_isolation" ON "driver_document_files" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "driver_application_events_account_isolation" ON "driver_application_events" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
-- A stored file is never changed and the history is append-only: no UPDATE on those two.
REVOKE ALL ON TABLE "driver_applications" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "driver_applications" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "driver_applications" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "driver_documents" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "driver_documents" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "driver_documents" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "driver_document_files" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "driver_document_files" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "driver_document_files" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "driver_application_events" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "driver_application_events" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "driver_application_events" TO mezon_app;--> statement-breakpoint
-- Platform staff review every driver's application through their own role. They decide and
-- review; they do not create applications, upload documents or rewrite history.
CREATE POLICY "driver_applications_platform_review" ON "driver_applications" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "driver_applications" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, UPDATE ON TABLE "driver_applications" TO mezon_platform;--> statement-breakpoint
CREATE POLICY "driver_documents_platform_review" ON "driver_documents" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "driver_documents" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, UPDATE ON TABLE "driver_documents" TO mezon_platform;--> statement-breakpoint
CREATE POLICY "driver_document_files_platform_review" ON "driver_document_files" AS PERMISSIVE FOR SELECT TO "mezon_platform" USING (true);--> statement-breakpoint
REVOKE ALL ON TABLE "driver_document_files" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT ON TABLE "driver_document_files" TO mezon_platform;--> statement-breakpoint
CREATE POLICY "driver_application_events_platform_review" ON "driver_application_events" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "driver_application_events" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "driver_application_events" TO mezon_platform;--> statement-breakpoint
-- Approving a driver gives the account its driver role and blocking takes it away. The platform
-- role gets exactly that: it sees and writes driver memberships and no other kind.
DROP POLICY IF EXISTS "account_memberships_platform_driver" ON "account_memberships";--> statement-breakpoint
CREATE POLICY "account_memberships_platform_driver" ON "account_memberships" AS PERMISSIVE FOR ALL TO "mezon_platform" USING ("kind" = 'driver') WITH CHECK ("kind" = 'driver');--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "account_memberships" TO mezon_platform;
