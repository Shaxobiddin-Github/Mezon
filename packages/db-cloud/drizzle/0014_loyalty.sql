CREATE TABLE "loyalty_ledger" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"hlc" text NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"customer_id" uuid NOT NULL,
	"entry_type" text NOT NULL,
	"points" bigint NOT NULL,
	"sale_id" uuid,
	"return_id" uuid,
	"created_by_user_id" uuid NOT NULL,
	CONSTRAINT "chk_loyalty_ledger_hlc_len" CHECK (length("loyalty_ledger"."hlc") = 58),
	CONSTRAINT "chk_loyalty_ledger_entry_type" CHECK ("loyalty_ledger"."entry_type" IN ('earn', 'redeem', 'void_reverse', 'return_reverse', 'adjust')),
	CONSTRAINT "chk_loyalty_ledger_points_nonzero" CHECK ("loyalty_ledger"."points" <> 0)
);
--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_return_id_returns_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_ledger" ADD CONSTRAINT "loyalty_ledger_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_loyalty_ledger_org_customer" ON "loyalty_ledger" USING btree ("organization_id","customer_id");--> statement-breakpoint
CREATE INDEX "idx_loyalty_ledger_org_sale" ON "loyalty_ledger" USING btree ("organization_id","sale_id") WHERE "loyalty_ledger"."sale_id" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "loyalty_ledger_tenant_isolation" ON "loyalty_ledger" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "loyalty_ledger" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "loyalty_ledger" FROM "mezon_app";--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "loyalty_ledger" TO "mezon_app";
