CREATE TABLE "risk_fund_payouts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"amount_tiyin" bigint NOT NULL,
	"recipient_kind" text NOT NULL,
	"recipient_id" uuid,
	"order_id" uuid,
	"region_id" uuid,
	"reason" text NOT NULL,
	"requested_by" text NOT NULL,
	"requested_at_ms" bigint NOT NULL,
	"decided_by" text,
	"decided_at_ms" bigint,
	"decision_note" text,
	CONSTRAINT "chk_risk_fund_payouts_status" CHECK ("risk_fund_payouts"."status" IN ('requested', 'approved', 'rejected')),
	CONSTRAINT "chk_risk_fund_payouts_amount" CHECK ("risk_fund_payouts"."amount_tiyin" > 0),
	CONSTRAINT "chk_risk_fund_payouts_recipient" CHECK (("risk_fund_payouts"."recipient_kind" IN ('courier', 'merchant') AND "risk_fund_payouts"."recipient_id" IS NOT NULL) OR ("risk_fund_payouts"."recipient_kind" = 'customer' AND "risk_fund_payouts"."recipient_id" IS NULL)),
	CONSTRAINT "chk_risk_fund_payouts_reason" CHECK (length(btrim("risk_fund_payouts"."reason")) > 0),
	CONSTRAINT "chk_risk_fund_payouts_decision" CHECK (("risk_fund_payouts"."status" = 'requested') = ("risk_fund_payouts"."decided_by" IS NULL) AND ("risk_fund_payouts"."decided_by" IS NULL) = ("risk_fund_payouts"."decided_at_ms" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "idx_risk_fund_payouts_status" ON "risk_fund_payouts" USING btree ("status","requested_at_ms");--> statement-breakpoint
-- Hand-written tail. Risk fund payments belong to the platform panel only: the tenant runtime
-- role gets nothing. A decided request is a fact: only the decision columns may be written.
ALTER TABLE "risk_fund_payouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "risk_fund_payouts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "risk_fund_payouts_platform_admin" ON "risk_fund_payouts" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "risk_fund_payouts" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "risk_fund_payouts" FROM mezon_app;--> statement-breakpoint
REVOKE ALL ON TABLE "risk_fund_payouts" FROM mezon_platform;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "risk_fund_payouts" TO mezon_platform;--> statement-breakpoint
GRANT UPDATE ("status", "decided_by", "decided_at_ms", "decision_note", "updated_at_ms") ON TABLE "risk_fund_payouts" TO mezon_platform;--> statement-breakpoint
-- The platform panel reads the money journal for its reports and adds the posting of an approved
-- risk fund payment. It can still never change or remove a line.
DROP POLICY IF EXISTS "ledger_entries_platform_admin" ON "ledger_entries";--> statement-breakpoint
CREATE POLICY "ledger_entries_platform_admin" ON "ledger_entries" AS PERMISSIVE FOR ALL TO "mezon_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "ledger_entries" TO mezon_platform;--> statement-breakpoint
-- Reports group fees by the order's region and merchant: read-only access for the panel.
DROP POLICY IF EXISTS "delivery_orders_platform_admin" ON "delivery_orders";--> statement-breakpoint
CREATE POLICY "delivery_orders_platform_admin" ON "delivery_orders" AS PERMISSIVE FOR SELECT TO "mezon_platform" USING (true);--> statement-breakpoint
GRANT SELECT ON TABLE "delivery_orders" TO mezon_platform;--> statement-breakpoint
DROP POLICY IF EXISTS "platform_regions_platform_admin" ON "platform_regions";--> statement-breakpoint
CREATE POLICY "platform_regions_platform_admin" ON "platform_regions" AS PERMISSIVE FOR SELECT TO "mezon_platform" USING (true);--> statement-breakpoint
GRANT SELECT ON TABLE "platform_regions" TO mezon_platform;
