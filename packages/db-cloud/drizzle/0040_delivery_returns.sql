CREATE TABLE "delivery_returns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" uuid NOT NULL,
	"region_id" uuid,
	"ticket_id" uuid,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"requested_by_kind" text NOT NULL,
	"requested_by_id" text,
	"customer_note" text,
	"photo_refs" text[] NOT NULL,
	"goods_refund_tiyin" bigint NOT NULL,
	"delivery_refund_tiyin" bigint NOT NULL,
	"payer" text NOT NULL,
	"merchant_decision" text,
	"merchant_decided_by" text,
	"merchant_decided_at_ms" bigint,
	"merchant_note" text,
	"decided_by_kind" text,
	"decided_by" text,
	"decided_at_ms" bigint,
	"decision_note" text,
	CONSTRAINT "chk_delivery_returns_kind" CHECK ("delivery_returns"."kind" IN ('refund', 'exchange')),
	CONSTRAINT "chk_delivery_returns_reason" CHECK ("delivery_returns"."reason" ~ '^[a-z][a-z0-9_]{1,39}$'),
	CONSTRAINT "chk_delivery_returns_status" CHECK ("delivery_returns"."status" IN ('requested', 'merchant_approved', 'merchant_rejected', 'approved', 'rejected')),
	CONSTRAINT "chk_delivery_returns_requested_by" CHECK ("delivery_returns"."requested_by_kind" IN ('customer', 'merchant', 'courier', 'operator', 'dispatcher')),
	CONSTRAINT "chk_delivery_returns_payer" CHECK ("delivery_returns"."payer" IN ('merchant', 'courier', 'risk_fund')),
	CONSTRAINT "chk_delivery_returns_money" CHECK ("delivery_returns"."goods_refund_tiyin" >= 0 AND "delivery_returns"."delivery_refund_tiyin" >= 0),
	CONSTRAINT "chk_delivery_returns_merchant_decision" CHECK ("delivery_returns"."merchant_decision" IS NULL OR "delivery_returns"."merchant_decision" IN ('approved', 'rejected')),
	CONSTRAINT "chk_delivery_returns_decided" CHECK (("delivery_returns"."status" IN ('approved', 'rejected')) = ("delivery_returns"."decided_at_ms" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "delivery_returns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "idx_delivery_returns_org_status" ON "delivery_returns" USING btree ("organization_id","status","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_delivery_returns_status" ON "delivery_returns" USING btree ("status","created_at_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "uidx_delivery_returns_one_live" ON "delivery_returns" USING btree ("order_id") WHERE "delivery_returns"."status" <> 'rejected';--> statement-breakpoint
CREATE POLICY "delivery_returns_tenant_isolation" ON "delivery_returns" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
-- A request is answered, never removed: the runtime role may add, read and update, not delete.
ALTER TABLE "delivery_returns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_returns" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_returns" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "delivery_returns" TO mezon_app;
