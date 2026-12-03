CREATE TABLE "platform_admins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"login" text NOT NULL,
	"display_name" text NOT NULL,
	"password_hash" text NOT NULL,
	"totp_secret_enc" text NOT NULL,
	"totp_last_step" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"failed_login_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until_ms" bigint,
	"last_login_at_ms" bigint,
	CONSTRAINT "chk_platform_admins_login_normalized" CHECK ("platform_admins"."login" = lower(trim("platform_admins"."login"))),
	CONSTRAINT "chk_platform_admins_status" CHECK ("platform_admins"."status" IN ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "platform_audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"admin_id" text,
	"admin_login" text NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"target_org_id" text,
	"target_type" text,
	"target_id" text,
	"ip" text NOT NULL,
	"user_agent" text NOT NULL,
	"details_json" text DEFAULT '{}' NOT NULL,
	CONSTRAINT "chk_platform_audit_outcome" CHECK ("platform_audit_log"."outcome" IN ('ok', 'denied', 'error'))
);
--> statement-breakpoint
CREATE TABLE "platform_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"admin_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at_ms" bigint NOT NULL,
	"revoked_at_ms" bigint,
	"confirmed_until_ms" bigint,
	"ip" text NOT NULL,
	"user_agent" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_platform_admins_login" ON "platform_admins" USING btree ("login");--> statement-breakpoint
CREATE INDEX "idx_platform_audit_created" ON "platform_audit_log" USING btree ("created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_platform_audit_org" ON "platform_audit_log" USING btree ("target_org_id","created_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_platform_sessions_hash" ON "platform_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "idx_platform_sessions_admin" ON "platform_sessions" USING btree ("admin_id");--> statement-breakpoint
-- Platform superadmin role. Created NOLOGIN here (no password ever lives in a migration); the
-- deploy's migration step then gives it the password from MEZON_PLATFORM_DB_PASSWORD on every run
-- (syncPgRolePassword). Without that variable the role cannot log in and the panel stays off.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_platform') THEN
    CREATE ROLE mezon_platform WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO mezon_platform;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_admins" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_admins" FROM mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_admins" FROM mezon_platform;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_sessions" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_sessions" FROM mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_sessions" FROM mezon_platform;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_audit_log" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_audit_log" FROM mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_audit_log" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "platform_admins" TO mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "platform_sessions" TO mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "platform_audit_log" TO mezon_platform;--> statement-breakpoint
-- The journal is append-only for every role, the table owner included.
CREATE OR REPLACE FUNCTION platform_audit_log_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'platform_audit_log is append-only' USING ERRCODE = '42501';
END;
$$;--> statement-breakpoint
CREATE TRIGGER trg_platform_audit_log_immutable
  BEFORE UPDATE OR DELETE ON "platform_audit_log"
  FOR EACH ROW EXECUTE FUNCTION platform_audit_log_immutable();--> statement-breakpoint
CREATE TRIGGER trg_platform_audit_log_no_truncate
  BEFORE TRUNCATE ON "platform_audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION platform_audit_log_immutable();--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_organizations_platform_admin" ON "cloud_organizations";--> statement-breakpoint
CREATE POLICY "cloud_organizations_platform_admin" ON "cloud_organizations" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_organizations" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_organizations" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_stores_platform_admin" ON "cloud_stores";--> statement-breakpoint
CREATE POLICY "cloud_stores_platform_admin" ON "cloud_stores" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_stores" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_stores" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_users_platform_admin" ON "cloud_users";--> statement-breakpoint
CREATE POLICY "cloud_users_platform_admin" ON "cloud_users" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_users" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_users" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_refresh_tokens_platform_admin" ON "cloud_refresh_tokens";--> statement-breakpoint
CREATE POLICY "cloud_refresh_tokens_platform_admin" ON "cloud_refresh_tokens" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_refresh_tokens" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, UPDATE ON TABLE "cloud_refresh_tokens" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_devices_platform_admin" ON "cloud_devices";--> statement-breakpoint
CREATE POLICY "cloud_devices_platform_admin" ON "cloud_devices" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_devices" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, UPDATE ON TABLE "cloud_devices" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_device_tokens_platform_admin" ON "cloud_device_tokens";--> statement-breakpoint
CREATE POLICY "cloud_device_tokens_platform_admin" ON "cloud_device_tokens" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_device_tokens" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, UPDATE ON TABLE "cloud_device_tokens" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_licences_platform_admin" ON "cloud_licences";--> statement-breakpoint
CREATE POLICY "cloud_licences_platform_admin" ON "cloud_licences" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_licences" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_licences" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "cloud_platform_invoices_platform_admin" ON "cloud_platform_invoices";--> statement-breakpoint
CREATE POLICY "cloud_platform_invoices_platform_admin" ON "cloud_platform_invoices" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_platform_invoices" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_platform_invoices" TO mezon_platform;--> statement-breakpoint
REVOKE ALL ON TABLE "cloud_login_identities" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "cloud_login_identities" TO mezon_platform;
