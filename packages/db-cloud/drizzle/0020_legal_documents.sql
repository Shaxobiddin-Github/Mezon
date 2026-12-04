CREATE TABLE "legal_consents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"document_version_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"content_hash" text NOT NULL,
	"accepted_at_ms" bigint NOT NULL,
	"locale" text NOT NULL,
	"context" text NOT NULL,
	"platform" text,
	"session_id" uuid,
	"ip" text NOT NULL,
	"user_agent" text NOT NULL,
	CONSTRAINT "chk_legal_consents_context" CHECK ("legal_consents"."context" IN ('sign_in', 'prompt')),
	CONSTRAINT "chk_legal_consents_locale" CHECK ("legal_consents"."locale" IN ('uz-Latn', 'uz-Cyrl', 'ru'))
);
--> statement-breakpoint
CREATE TABLE "legal_document_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"title_json" text NOT NULL,
	"body_json" text NOT NULL,
	"change_summary_json" text,
	"content_hash" text NOT NULL,
	"requires_reconsent" boolean DEFAULT true NOT NULL,
	"effective_from_ms" bigint,
	"created_by" text NOT NULL,
	"created_by_name" text NOT NULL,
	"published_at_ms" bigint,
	"published_by" text,
	"published_by_name" text,
	"withdrawn_at_ms" bigint,
	"withdrawn_by" text,
	CONSTRAINT "chk_legal_document_versions_kind" CHECK ("legal_document_versions"."kind" ~ '^[a-z][a-z0-9_]{1,39}$'),
	CONSTRAINT "chk_legal_document_versions_version" CHECK ("legal_document_versions"."version" >= 1),
	CONSTRAINT "chk_legal_document_versions_status" CHECK ("legal_document_versions"."status" IN ('draft', 'published', 'withdrawn')),
	CONSTRAINT "chk_legal_document_versions_published" CHECK (("legal_document_versions"."status" = 'draft') = ("legal_document_versions"."published_at_ms" IS NULL) AND ("legal_document_versions"."status" = 'draft') = ("legal_document_versions"."effective_from_ms" IS NULL)),
	CONSTRAINT "chk_legal_document_versions_withdrawn" CHECK (("legal_document_versions"."status" = 'withdrawn') = ("legal_document_versions"."withdrawn_at_ms" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_legal_consents_account_version" ON "legal_consents" USING btree ("account_id","document_version_id");--> statement-breakpoint
CREATE INDEX "idx_legal_consents_account_kind" ON "legal_consents" USING btree ("account_id","kind");--> statement-breakpoint
CREATE INDEX "idx_legal_consents_version" ON "legal_consents" USING btree ("document_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_legal_document_versions_kind_version" ON "legal_document_versions" USING btree ("kind","version");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_legal_document_versions_draft" ON "legal_document_versions" USING btree ("kind") WHERE "legal_document_versions"."status" = 'draft';--> statement-breakpoint
CREATE INDEX "idx_legal_document_versions_effective" ON "legal_document_versions" USING btree ("kind","effective_from_ms");--> statement-breakpoint
-- Document versions are platform data: the runtime role reads them and (through the server's
-- command line) prepares and publishes them; the platform panel's own role may do the same.
ALTER TABLE "legal_document_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "legal_document_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "legal_document_versions_all" ON "legal_document_versions" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "legal_document_versions_platform" ON "legal_document_versions" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "legal_document_versions" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "legal_document_versions" FROM mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "legal_document_versions" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "legal_document_versions" TO mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "legal_document_versions" TO mezon_platform;--> statement-breakpoint
-- A published text is frozen for every role, the table owner included: consents point at it.
-- After publication the only change allowed is withdrawing the version.
CREATE OR REPLACE FUNCTION legal_document_versions_freeze()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'a published legal document version cannot be deleted' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (
       NEW.status = 'draft'
       OR (OLD.status = 'withdrawn' AND NEW.status <> 'withdrawn')
       OR (NEW.kind, NEW.version, NEW.title_json, NEW.body_json, NEW.change_summary_json,
           NEW.content_hash, NEW.requires_reconsent, NEW.effective_from_ms, NEW.published_at_ms,
           NEW.published_by, NEW.published_by_name)
          IS DISTINCT FROM
          (OLD.kind, OLD.version, OLD.title_json, OLD.body_json, OLD.change_summary_json,
           OLD.content_hash, OLD.requires_reconsent, OLD.effective_from_ms, OLD.published_at_ms,
           OLD.published_by, OLD.published_by_name)
     ) THEN
    RAISE EXCEPTION 'a published legal document version cannot be changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER trg_legal_document_versions_freeze
  BEFORE UPDATE OR DELETE ON "legal_document_versions"
  FOR EACH ROW EXECUTE FUNCTION legal_document_versions_freeze();--> statement-breakpoint
-- Consents belong to one account: the runtime role sees and adds them only inside that account's
-- context, and can neither rewrite nor remove one. The platform role may read them (reports for
-- the lawyer); it cannot write.
ALTER TABLE "legal_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "legal_consents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "legal_consents_account_isolation" ON "legal_consents" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
CREATE POLICY "legal_consents_platform_read" ON "legal_consents" AS PERMISSIVE FOR SELECT TO "mezon_platform" USING (true);--> statement-breakpoint
REVOKE ALL ON TABLE "legal_consents" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "legal_consents" FROM mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "legal_consents" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "legal_consents" TO mezon_app;--> statement-breakpoint
GRANT SELECT ON TABLE "legal_consents" TO mezon_platform;
