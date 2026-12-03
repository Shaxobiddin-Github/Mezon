CREATE TABLE "platform_secrets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"key" text NOT NULL,
	"scope_kind" text NOT NULL,
	"scope_id" uuid,
	"ciphertext" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"changed_by" text NOT NULL,
	"changed_by_name" text NOT NULL,
	CONSTRAINT "chk_platform_secrets_key" CHECK ("platform_secrets"."key" ~ '^[a-z][a-z0-9_]*([.][a-z][a-z0-9_]*){1,5}$'),
	CONSTRAINT "chk_platform_secrets_scope" CHECK ("platform_secrets"."scope_kind" IN ('platform', 'region', 'organization') AND ("platform_secrets"."scope_kind" = 'platform') = ("platform_secrets"."scope_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "platform_settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"key" text NOT NULL,
	"scope_kind" text NOT NULL,
	"scope_id" uuid,
	"value_json" text,
	"effective_from_ms" bigint NOT NULL,
	"changed_by" text NOT NULL,
	"changed_by_name" text NOT NULL,
	"note" text,
	"approved_by" text,
	"cancelled_at_ms" bigint,
	"cancelled_by" text,
	CONSTRAINT "chk_platform_settings_key" CHECK ("platform_settings"."key" ~ '^[a-z][a-z0-9_]*([.][a-z][a-z0-9_]*){1,5}$'),
	CONSTRAINT "chk_platform_settings_scope" CHECK ("platform_settings"."scope_kind" IN ('platform', 'region', 'organization') AND ("platform_settings"."scope_kind" = 'platform') = ("platform_settings"."scope_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_platform_secrets_key_scope" ON "platform_secrets" USING btree ("key","scope_kind",coalesce("scope_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "idx_platform_settings_lookup" ON "platform_settings" USING btree ("key","scope_kind","scope_id","effective_from_ms");--> statement-breakpoint
-- Platform data, isolated from tenants by the application layer; the runtime role may add
-- rows but never rewrite or delete a past value.
ALTER TABLE "platform_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "platform_settings_all" ON "platform_settings" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "platform_settings" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_settings" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "platform_settings" TO mezon_app;--> statement-breakpoint
GRANT UPDATE ("cancelled_at_ms", "cancelled_by", "updated_at_ms") ON TABLE "platform_settings" TO mezon_app;--> statement-breakpoint
ALTER TABLE "platform_secrets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "platform_secrets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "platform_secrets_all" ON "platform_secrets" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "platform_secrets" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "platform_secrets" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "platform_secrets" TO mezon_app;
