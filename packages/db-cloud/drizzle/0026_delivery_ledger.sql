CREATE TABLE "ledger_day_closings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"courier_account_id" uuid NOT NULL,
	"business_day" text NOT NULL,
	"collected_tiyin" bigint NOT NULL,
	"paid_to_merchants_tiyin" bigint NOT NULL,
	"handed_over_tiyin" bigint NOT NULL,
	"kept_tiyin" bigint NOT NULL,
	"platform_fees_tiyin" bigint NOT NULL,
	"closed_by" text NOT NULL,
	"closed_at_ms" bigint NOT NULL,
	CONSTRAINT "chk_ledger_day_closings_zero" CHECK ("ledger_day_closings"."collected_tiyin" - "ledger_day_closings"."paid_to_merchants_tiyin" - "ledger_day_closings"."handed_over_tiyin" - "ledger_day_closings"."kept_tiyin" = 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"posting_key" text NOT NULL,
	"line_no" integer NOT NULL,
	"order_id" uuid,
	"account" text NOT NULL,
	"owner_id" uuid,
	"amount_tiyin" bigint NOT NULL,
	"business_day" text NOT NULL,
	"occurred_at_ms" bigint NOT NULL,
	"memo" text,
	CONSTRAINT "chk_ledger_entries_amount" CHECK ("ledger_entries"."amount_tiyin" <> 0),
	CONSTRAINT "chk_ledger_entries_day" CHECK ("ledger_entries"."business_day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "chk_ledger_entries_account" CHECK ("ledger_entries"."account" IN ('customer', 'courier_cash', 'courier_balance', 'merchant_cash', 'merchant_account', 'platform_income', 'risk_fund', 'office_cash', 'bank'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_ledger_day_closings_once" ON "ledger_day_closings" USING btree ("courier_account_id","business_day");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_ledger_entries_posting_line" ON "ledger_entries" USING btree ("posting_key","line_no");--> statement-breakpoint
CREATE INDEX "idx_ledger_entries_owner_day" ON "ledger_entries" USING btree ("owner_id","business_day","account");--> statement-breakpoint
CREATE INDEX "idx_ledger_entries_order" ON "ledger_entries" USING btree ("order_id");--> statement-breakpoint
-- The money journal is append-only: the runtime role may add a line and read, never change or
-- remove one. A correction is a new posting, not an edit.
ALTER TABLE "ledger_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ledger_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "ledger_entries_all" ON "ledger_entries" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "ledger_entries" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "ledger_entries" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "ledger_entries" TO mezon_app;--> statement-breakpoint
ALTER TABLE "ledger_day_closings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ledger_day_closings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "ledger_day_closings_all" ON "ledger_day_closings" AS PERMISSIVE FOR ALL TO "mezon_app" USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON TABLE "ledger_day_closings" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "ledger_day_closings" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "ledger_day_closings" TO mezon_app;
