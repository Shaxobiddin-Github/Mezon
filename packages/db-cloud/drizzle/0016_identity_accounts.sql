CREATE TABLE "account_login_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"phone" text NOT NULL,
	"purpose" text NOT NULL,
	"code_hash" text NOT NULL,
	"channel" text NOT NULL,
	"device_id" text NOT NULL,
	"ip" text NOT NULL,
	"expires_at_ms" bigint NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"consumed_at_ms" bigint,
	"account_id" uuid,
	CONSTRAINT "chk_account_login_codes_purpose" CHECK ("account_login_codes"."purpose" IN ('login', 'phone_change_old', 'phone_change_new')),
	CONSTRAINT "chk_account_login_codes_channel" CHECK ("account_login_codes"."channel" IN ('sms', 'telegram', 'test')),
	CONSTRAINT "chk_account_login_codes_attempts" CHECK ("account_login_codes"."failed_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account_memberships" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"organization_id" uuid,
	"branch_id" uuid,
	"region_id" uuid,
	"role_keys_json" text DEFAULT '[]' NOT NULL,
	"legacy_cloud_user_id" text,
	"legacy_hub_user_id" text,
	"last_used_at_ms" bigint,
	"second_factor_grace_until_ms" bigint,
	CONSTRAINT "chk_account_memberships_kind" CHECK ("account_memberships"."kind" IN ('customer', 'org_owner', 'branch_manager', 'org_staff', 'org_courier', 'driver', 'fleet_owner', 'platform_staff')),
	CONSTRAINT "chk_account_memberships_status" CHECK ("account_memberships"."status" IN ('application', 'in_review', 'active', 'suspended', 'blocked')),
	CONSTRAINT "chk_account_memberships_org_kinds" CHECK (("account_memberships"."kind" IN ('org_owner', 'branch_manager', 'org_staff', 'org_courier')) = ("account_memberships"."organization_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "account_phone_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"from_ms" bigint NOT NULL,
	"to_ms" bigint
);
--> statement-breakpoint
CREATE TABLE "account_second_factors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"secret_enc" text NOT NULL,
	"last_step" bigint DEFAULT 0 NOT NULL,
	"confirmed_at_ms" bigint,
	"recovery_hashes_json" text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"prev_token_hash" text,
	"platform" text NOT NULL,
	"device_id" text NOT NULL,
	"device_name" text,
	"ip" text NOT NULL,
	"user_agent" text NOT NULL,
	"expires_at_ms" bigint NOT NULL,
	"last_seen_at_ms" bigint NOT NULL,
	"revoked_at_ms" bigint,
	"active_membership_id" uuid,
	"second_factor_at_ms" bigint,
	"elevated_until_ms" bigint,
	CONSTRAINT "chk_account_sessions_platform" CHECK ("account_sessions"."platform" IN ('web', 'android', 'ios', 'pos'))
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"phone" text NOT NULL,
	"display_name" text,
	"locale" text DEFAULT 'uz-Latn' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_login_at_ms" bigint,
	"blocked_until_ms" bigint,
	"block_reason" text,
	CONSTRAINT "chk_accounts_phone" CHECK ("accounts"."phone" ~ '^\+[1-9][0-9]{9,14}$'),
	CONSTRAINT "chk_accounts_locale" CHECK ("accounts"."locale" IN ('uz-Latn', 'uz-Cyrl', 'ru')),
	CONSTRAINT "chk_accounts_status" CHECK ("accounts"."status" IN ('active', 'blocked', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "platform_regions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"parent_id" uuid,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"name_json" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"timezone" text DEFAULT 'Asia/Tashkent' NOT NULL,
	CONSTRAINT "chk_platform_regions_kind" CHECK ("platform_regions"."kind" IN ('country', 'province', 'district', 'locality')),
	CONSTRAINT "chk_platform_regions_status" CHECK ("platform_regions"."status" IN ('draft', 'test', 'open', 'paused')),
	CONSTRAINT "chk_platform_regions_root" CHECK (("platform_regions"."kind" = 'country') = ("platform_regions"."parent_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "idx_account_login_codes_phone" ON "account_login_codes" USING btree ("phone","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_account_login_codes_device" ON "account_login_codes" USING btree ("device_id","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_account_login_codes_ip" ON "account_login_codes" USING btree ("ip","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_account_memberships_account" ON "account_memberships" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "idx_account_memberships_org" ON "account_memberships" USING btree ("organization_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_account_memberships_scope" ON "account_memberships" USING btree ("account_id","kind",coalesce("organization_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("branch_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("region_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_account_memberships_legacy_cloud" ON "account_memberships" USING btree ("organization_id","legacy_cloud_user_id") WHERE "account_memberships"."legacy_cloud_user_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_account_phone_history_account" ON "account_phone_history" USING btree ("account_id","from_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_account_second_factors_account" ON "account_second_factors" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_account_sessions_hash" ON "account_sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "idx_account_sessions_prev_hash" ON "account_sessions" USING btree ("prev_token_hash");--> statement-breakpoint
CREATE INDEX "idx_account_sessions_account" ON "account_sessions" USING btree ("account_id","revoked_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_accounts_phone" ON "accounts" USING btree ("phone") WHERE "accounts"."status" <> 'archived';--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_platform_regions_code" ON "platform_regions" USING btree ("code");--> statement-breakpoint
CREATE INDEX "idx_platform_regions_parent" ON "platform_regions" USING btree ("parent_id");--> statement-breakpoint
-- Fail-closed account context reader, the twin of mezon_current_organization_id(): NULL when
-- app.account_id is unset, empty or not a UUIDv7.
CREATE OR REPLACE FUNCTION mezon_current_account_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN NULLIF(current_setting('app.account_id', true), '') IS NULL THEN NULL
    WHEN current_setting('app.account_id', true) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      THEN current_setting('app.account_id', true)::uuid
    ELSE NULL
  END;
$$;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION mezon_current_account_id() TO mezon_app;--> statement-breakpoint
ALTER TABLE "accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_phone_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_phone_history" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_second_factors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_second_factors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_memberships" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_memberships" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_login_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_login_codes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_regions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_regions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "accounts_account_isolation" ON "accounts" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("id" = mezon_current_account_id()) WITH CHECK ("id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "account_phone_history_account_isolation" ON "account_phone_history" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "account_sessions_account_isolation" ON "account_sessions" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "account_second_factors_account_isolation" ON "account_second_factors" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "account_memberships_account_isolation" ON "account_memberships" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
-- An organization also sees and manages the memberships that belong to it (its own staff).
CREATE POLICY "account_memberships_tenant_isolation" ON "account_memberships" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" IS NOT NULL AND "organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" IS NOT NULL AND "organization_id" = mezon_current_organization_id());--> statement-breakpoint
-- One-time codes exist before anyone is signed in, so there is no context to isolate them by.
CREATE POLICY "account_login_codes_pre_auth" ON "account_login_codes" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "platform_regions_read" ON "platform_regions" AS PERMISSIVE FOR SELECT TO "mezon_app" USING (true);--> statement-breakpoint
REVOKE ALL ON TABLE "accounts" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "accounts" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "accounts" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "account_phone_history" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "account_phone_history" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "account_phone_history" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "account_sessions" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "account_sessions" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "account_sessions" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "account_second_factors" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "account_second_factors" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "account_second_factors" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "account_memberships" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "account_memberships" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "account_memberships" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "account_login_codes" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "account_login_codes" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "account_login_codes" TO mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_regions" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_regions" FROM mezon_app;--> statement-breakpoint
GRANT SELECT ON TABLE "platform_regions" TO mezon_app;--> statement-breakpoint
-- Pre-auth lookups. mezon_app cannot list accounts or sessions; it can only ask these two exact
-- questions, the same way auth_lookup_login works for the password login.
GRANT SELECT ON TABLE "accounts" TO mezon_auth_owner;--> statement-breakpoint
GRANT SELECT ON TABLE "account_sessions" TO mezon_auth_owner;--> statement-breakpoint
CREATE POLICY "accounts_auth_lookup" ON "accounts" AS PERMISSIVE FOR SELECT TO "mezon_auth_owner" USING (true);--> statement-breakpoint
CREATE POLICY "account_sessions_auth_lookup" ON "account_sessions" AS PERMISSIVE FOR SELECT TO "mezon_auth_owner" USING (true);--> statement-breakpoint
CREATE OR REPLACE FUNCTION identity_find_account_by_phone(p_phone text)
RETURNS TABLE (account_id text, account_status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT a.id::text, a.status
    FROM public.accounts a
   WHERE a.phone = p_phone AND a.status <> 'archived'
$$;--> statement-breakpoint
ALTER FUNCTION identity_find_account_by_phone(text) OWNER TO mezon_auth_owner;--> statement-breakpoint
REVOKE ALL ON FUNCTION identity_find_account_by_phone(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity_find_account_by_phone(text) TO mezon_app;--> statement-breakpoint
-- matched = 'current' for the live refresh secret, 'previous' for the one just rotated out
-- (presenting it again means the token leaked: the caller revokes the session).
CREATE OR REPLACE FUNCTION identity_find_session(p_token_hash text)
RETURNS TABLE (session_id text, account_id text, matched text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT s.id::text, s.account_id::text,
         CASE WHEN s.token_hash = p_token_hash THEN 'current' ELSE 'previous' END
    FROM public.account_sessions s
   WHERE s.token_hash = p_token_hash OR s.prev_token_hash = p_token_hash
$$;--> statement-breakpoint
ALTER FUNCTION identity_find_session(text) OWNER TO mezon_auth_owner;--> statement-breakpoint
REVOKE ALL ON FUNCTION identity_find_session(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity_find_session(text) TO mezon_app;--> statement-breakpoint
-- The first service area: Uzbekistan → Samarqand viloyati → Kattaqo'rg'on shahri. All start as
-- 'draft'; a region is opened from the platform panel once its checklist passes.
INSERT INTO "platform_regions" ("id", "created_at_ms", "updated_at_ms", "parent_id", "kind", "code", "name_json", "status") VALUES
  ('01940000-0000-7000-8000-000000000001', 1796256000000, 1796256000000, NULL, 'country', 'uz', '{"uz-Latn":"O''zbekiston","uz-Cyrl":"Ўзбекистон","ru":"Узбекистан"}', 'draft'),
  ('01940000-0000-7000-8000-000000000002', 1796256000000, 1796256000000, '01940000-0000-7000-8000-000000000001', 'province', 'uz-sa', '{"uz-Latn":"Samarqand viloyati","uz-Cyrl":"Самарқанд вилояти","ru":"Самаркандская область"}', 'draft'),
  ('01940000-0000-7000-8000-000000000003', 1796256000000, 1796256000000, '01940000-0000-7000-8000-000000000002', 'district', 'uz-sa-kattaqorgon-sh', '{"uz-Latn":"Kattaqo''rg''on shahri","uz-Cyrl":"Каттақўрғон шаҳри","ru":"город Каттакурган"}', 'draft')
ON CONFLICT DO NOTHING;
