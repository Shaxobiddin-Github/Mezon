CREATE TABLE "delivery_order_transitions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"order_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text,
	"reason" text,
	"note" text,
	"lat" double precision,
	"lon" double precision,
	"occurred_at_ms" bigint NOT NULL,
	CONSTRAINT "chk_delivery_order_transitions_to" CHECK ("delivery_order_transitions"."to_status" IN ('new', 'accepted', 'preparing', 'ready', 'on_the_way', 'delivered', 'returned', 'closed', 'cancelled')),
	CONSTRAINT "chk_delivery_order_transitions_from" CHECK ("delivery_order_transitions"."from_status" IS NULL OR "delivery_order_transitions"."from_status" IN ('new', 'accepted', 'preparing', 'ready', 'on_the_way', 'delivered', 'returned', 'closed', 'cancelled')),
	CONSTRAINT "chk_delivery_order_transitions_actor" CHECK ("delivery_order_transitions"."actor_kind" IN ('customer', 'merchant', 'courier', 'operator', 'dispatcher', 'system'))
);
--> statement-breakpoint
ALTER TABLE "delivery_order_transitions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "delivery_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"created_at_ms" bigint NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"store_id" uuid NOT NULL,
	"region_id" uuid,
	"kind" text DEFAULT 'goods' NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"status_changed_at_ms" bigint NOT NULL,
	"deadline_at_ms" bigint,
	"shop_order_id" uuid,
	"customer_account_id" uuid,
	"customer_name" text,
	"customer_phone" text NOT NULL,
	"pickup_lat" double precision,
	"pickup_lon" double precision,
	"drop_address" text,
	"drop_landmark" text,
	"drop_lat" double precision,
	"drop_lon" double precision,
	"goods_total_tiyin" bigint NOT NULL,
	"delivery_fee_tiyin" bigint NOT NULL,
	"customer_delivery_fee_tiyin" bigint NOT NULL,
	"distance_m" integer,
	"weight_g" integer,
	"payment_method" text DEFAULT 'cash' NOT NULL,
	"courier_account_id" uuid,
	"courier_kind" text,
	"prep_minutes" integer,
	"cancel_reason" text,
	CONSTRAINT "chk_delivery_orders_status" CHECK ("delivery_orders"."status" IN ('new', 'accepted', 'preparing', 'ready', 'on_the_way', 'delivered', 'returned', 'closed', 'cancelled')),
	CONSTRAINT "chk_delivery_orders_source" CHECK ("delivery_orders"."source" IN ('customer', 'operator', 'cashier')),
	CONSTRAINT "chk_delivery_orders_kind" CHECK ("delivery_orders"."kind" ~ '^[a-z][a-z0-9_]{1,39}$'),
	CONSTRAINT "chk_delivery_orders_payment" CHECK ("delivery_orders"."payment_method" IN ('cash', 'payme', 'click')),
	CONSTRAINT "chk_delivery_orders_courier_kind" CHECK ("delivery_orders"."courier_kind" IS NULL OR "delivery_orders"."courier_kind" IN ('platform', 'own')),
	CONSTRAINT "chk_delivery_orders_money" CHECK ("delivery_orders"."goods_total_tiyin" >= 0 AND "delivery_orders"."delivery_fee_tiyin" >= 0 AND "delivery_orders"."customer_delivery_fee_tiyin" >= 0 AND "delivery_orders"."customer_delivery_fee_tiyin" <= "delivery_orders"."delivery_fee_tiyin"),
	CONSTRAINT "chk_delivery_orders_drop_point" CHECK (("delivery_orders"."drop_lat" IS NULL) = ("delivery_orders"."drop_lon" IS NULL) AND ("delivery_orders"."drop_lat" IS NULL OR ("delivery_orders"."drop_lat" BETWEEN -90 AND 90 AND "delivery_orders"."drop_lon" BETWEEN -180 AND 180))),
	CONSTRAINT "chk_delivery_orders_cancel_reason" CHECK (("delivery_orders"."status" = 'cancelled') = ("delivery_orders"."cancel_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "delivery_orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "idx_delivery_order_transitions_order" ON "delivery_order_transitions" USING btree ("organization_id","order_id","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_delivery_orders_org_status" ON "delivery_orders" USING btree ("organization_id","status","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_delivery_orders_store_time" ON "delivery_orders" USING btree ("organization_id","store_id","created_at_ms");--> statement-breakpoint
CREATE INDEX "idx_delivery_orders_courier" ON "delivery_orders" USING btree ("courier_account_id","status");--> statement-breakpoint
CREATE INDEX "idx_delivery_orders_deadline" ON "delivery_orders" USING btree ("deadline_at_ms");--> statement-breakpoint
CREATE POLICY "delivery_order_transitions_tenant_isolation" ON "delivery_order_transitions" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
CREATE POLICY "delivery_orders_tenant_isolation" ON "delivery_orders" AS PERMISSIVE FOR ALL TO "mezon_app" USING ("organization_id" = mezon_current_organization_id()) WITH CHECK ("organization_id" = mezon_current_organization_id());--> statement-breakpoint
ALTER TABLE "delivery_orders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_orders" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_orders" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "delivery_orders" TO mezon_app;--> statement-breakpoint
-- The journal is unchangeable: the runtime role may add a row and read, never change or remove.
ALTER TABLE "delivery_order_transitions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_order_transitions" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_order_transitions" FROM mezon_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "delivery_order_transitions" TO mezon_app;
