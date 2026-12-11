ALTER TABLE "cloud_shop_orders" ADD COLUMN "delivery_fee_tiyin" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "delivery_zone" text;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "payment_method" text DEFAULT 'cash' NOT NULL;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "courier_name" text;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD COLUMN "courier_phone" text;--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD CONSTRAINT "chk_cloud_shop_orders_delivery_fee" CHECK ("cloud_shop_orders"."delivery_fee_tiyin" >= 0);--> statement-breakpoint
ALTER TABLE "cloud_shop_orders" ADD CONSTRAINT "chk_cloud_shop_orders_payment_method" CHECK ("cloud_shop_orders"."payment_method" IN ('cash', 'card', 'transfer'));