CREATE TABLE "support_ticket_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"ticket_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"actor_name" text NOT NULL,
	"visibility" text NOT NULL,
	"body" text,
	"attachments_json" text DEFAULT '[]' NOT NULL,
	"meta_json" text DEFAULT '{}' NOT NULL,
	CONSTRAINT "chk_support_ticket_events_kind" CHECK ("support_ticket_events"."kind" IN ('created', 'message', 'note', 'status', 'assigned')),
	CONSTRAINT "chk_support_ticket_events_actor" CHECK ("support_ticket_events"."actor_kind" IN ('requester', 'operator', 'system')),
	CONSTRAINT "chk_support_ticket_events_visibility" CHECK ("support_ticket_events"."visibility" IN ('public', 'internal'))
);
--> statement-breakpoint
CREATE TABLE "support_tickets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"code" text NOT NULL,
	"requester_kind" text NOT NULL,
	"requester_account_id" uuid,
	"requester_name" text,
	"requester_phone" text,
	"guest_token_hash" text,
	"related_organization_id" uuid,
	"subject_type" text,
	"subject_id" text,
	"type_key" text NOT NULL,
	"status_key" text NOT NULL,
	"status_category" text NOT NULL,
	"title" text NOT NULL,
	"assignee_id" text,
	"assignee_name" text,
	"first_response_due_ms" bigint,
	"resolve_due_ms" bigint,
	"first_responded_at_ms" bigint,
	"resolved_at_ms" bigint,
	"sla_paused_at_ms" bigint,
	"last_activity_at_ms" bigint NOT NULL,
	CONSTRAINT "chk_support_tickets_requester_kind" CHECK ("support_tickets"."requester_kind" IN ('customer', 'merchant', 'courier', 'guest')),
	CONSTRAINT "chk_support_tickets_status_category" CHECK ("support_tickets"."status_category" IN ('open', 'waiting', 'closed')),
	CONSTRAINT "chk_support_tickets_guest" CHECK (("support_tickets"."requester_kind" = 'guest') = ("support_tickets"."requester_account_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "idx_support_ticket_events_ticket" ON "support_ticket_events" USING btree ("ticket_id","created_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_support_tickets_code" ON "support_tickets" USING btree ("code");--> statement-breakpoint
CREATE INDEX "idx_support_tickets_requester" ON "support_tickets" USING btree ("requester_account_id","last_activity_at_ms");--> statement-breakpoint
CREATE INDEX "idx_support_tickets_queue" ON "support_tickets" USING btree ("status_category","last_activity_at_ms");--> statement-breakpoint
CREATE INDEX "idx_support_tickets_assignee" ON "support_tickets" USING btree ("assignee_id","status_category");--> statement-breakpoint
-- Platform data without a tenant: the runtime role works with tickets, and can only add to the
-- journal (no UPDATE or DELETE on it, so a written step stays as it was).
ALTER TABLE "support_tickets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_tickets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "support_tickets_all" ON "support_tickets" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "support_tickets" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "support_tickets" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "support_tickets" TO mezon_app;--> statement-breakpoint
ALTER TABLE "support_ticket_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "support_ticket_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "support_ticket_events_all" ON "support_ticket_events" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "support_ticket_events" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "support_ticket_events" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "support_ticket_events" TO mezon_app;
