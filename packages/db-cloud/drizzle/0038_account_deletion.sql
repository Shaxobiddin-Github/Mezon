CREATE TABLE "account_deletion_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"requested_at_ms" bigint NOT NULL,
	"execute_after_ms" bigint NOT NULL,
	"source" text NOT NULL,
	"cancelled_at_ms" bigint,
	"executed_at_ms" bigint,
	CONSTRAINT "chk_account_deletion_requests_end" CHECK ("account_deletion_requests"."cancelled_at_ms" IS NULL OR "account_deletion_requests"."executed_at_ms" IS NULL)
);
--> statement-breakpoint
CREATE INDEX "idx_account_deletion_requests_account" ON "account_deletion_requests" USING btree ("account_id","requested_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_account_deletion_requests_open" ON "account_deletion_requests" USING btree ("account_id") WHERE "account_deletion_requests"."cancelled_at_ms" IS NULL AND "account_deletion_requests"."executed_at_ms" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_account_deletion_requests_due" ON "account_deletion_requests" USING btree ("execute_after_ms") WHERE "account_deletion_requests"."cancelled_at_ms" IS NULL AND "account_deletion_requests"."executed_at_ms" IS NULL;--> statement-breakpoint
-- Isolated by account, like the other account_* tables (0016): mezon_app sees a row only inside
-- withPgAccountContext. Rows are never deleted: a carried-out request is the record that the
-- person asked for it.
ALTER TABLE "account_deletion_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "account_deletion_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "account_deletion_requests_account_isolation" ON "account_deletion_requests" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("account_id" = mezon_current_account_id()) WITH CHECK ("account_id" = mezon_current_account_id());--> statement-breakpoint
REVOKE ALL ON TABLE "account_deletion_requests" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "account_deletion_requests" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "account_deletion_requests" TO mezon_app;--> statement-breakpoint
-- The job that carries due requests out has no account context yet. It may ask exactly one
-- question: which accounts are due. It gets ids and nothing else.
GRANT SELECT ON TABLE "account_deletion_requests" TO mezon_auth_owner;--> statement-breakpoint
CREATE POLICY "account_deletion_requests_due_lookup" ON "account_deletion_requests" AS PERMISSIVE FOR SELECT TO "mezon_auth_owner" USING (true);--> statement-breakpoint
CREATE OR REPLACE FUNCTION identity_due_account_deletions(p_now_ms bigint, p_limit integer)
RETURNS TABLE (account_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT r.account_id::text
    FROM public.account_deletion_requests r
   WHERE r.cancelled_at_ms IS NULL AND r.executed_at_ms IS NULL AND r.execute_after_ms <= p_now_ms
   ORDER BY r.execute_after_ms, r.id
   LIMIT p_limit
$$;--> statement-breakpoint
ALTER FUNCTION identity_due_account_deletions(bigint, integer) OWNER TO mezon_auth_owner;--> statement-breakpoint
REVOKE ALL ON FUNCTION identity_due_account_deletions(bigint, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION identity_due_account_deletions(bigint, integer) TO mezon_app;
