CREATE TABLE `store_product_overrides` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`device_id` text NOT NULL,
	`hlc` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`deleted_at_ms` integer,
	`target_store_id` text NOT NULL,
	`product_id` text NOT NULL,
	`variant_id` text,
	`sale_price` integer,
	`is_available` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`variant_id`) REFERENCES `product_variants`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_store_product_overrides_hlc_len" CHECK(length("store_product_overrides"."hlc") = 58),
	CONSTRAINT "chk_store_product_overrides_created_at_ms_int" CHECK(typeof("store_product_overrides"."created_at_ms") = 'integer'),
	CONSTRAINT "chk_store_product_overrides_updated_at_ms_int" CHECK(typeof("store_product_overrides"."updated_at_ms") = 'integer'),
	CONSTRAINT "chk_store_product_overrides_deleted_at_ms_int" CHECK("store_product_overrides"."deleted_at_ms" IS NULL OR typeof("store_product_overrides"."deleted_at_ms") = 'integer'),
	CONSTRAINT "chk_store_product_overrides_sale_price_int" CHECK("store_product_overrides"."sale_price" IS NULL OR typeof("store_product_overrides"."sale_price") = 'integer'),
	CONSTRAINT "chk_store_product_overrides_price_nonneg" CHECK("store_product_overrides"."sale_price" IS NULL OR "store_product_overrides"."sale_price" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uidx_store_product_overrides_product` ON `store_product_overrides` (`organization_id`,`target_store_id`,`product_id`) WHERE "store_product_overrides"."variant_id" IS NULL AND "store_product_overrides"."deleted_at_ms" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uidx_store_product_overrides_variant` ON `store_product_overrides` (`organization_id`,`target_store_id`,`variant_id`) WHERE "store_product_overrides"."variant_id" IS NOT NULL AND "store_product_overrides"."deleted_at_ms" IS NULL;--> statement-breakpoint
CREATE INDEX `idx_store_product_overrides_store` ON `store_product_overrides` (`organization_id`,`target_store_id`) WHERE "store_product_overrides"."deleted_at_ms" IS NULL;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_store_product_overrides_no_delete";--> statement-breakpoint
CREATE TRIGGER "trg_store_product_overrides_no_delete"
BEFORE DELETE ON "store_product_overrides"
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'ATTR table "store_product_overrides" forbids physical DELETE: use tombstone');
END;
