CREATE TABLE `product_sale_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`device_id` text NOT NULL,
	`hlc` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`updated_at_ms` integer NOT NULL,
	`deleted_at_ms` integer,
	`product_id` text NOT NULL,
	`min_age` integer,
	`prescription_required` integer DEFAULT false NOT NULL,
	`online_sale_allowed` integer DEFAULT true NOT NULL,
	`delivery_allowed` integer DEFAULT true NOT NULL,
	`qty_step` integer,
	`min_qty` integer,
	`approx_weight` integer DEFAULT false NOT NULL,
	`marking_required` integer DEFAULT false NOT NULL,
	`licence_kind` text,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_product_sale_rules_hlc_len" CHECK(length("product_sale_rules"."hlc") = 58),
	CONSTRAINT "chk_product_sale_rules_created_at_ms_int" CHECK(typeof("product_sale_rules"."created_at_ms") = 'integer'),
	CONSTRAINT "chk_product_sale_rules_updated_at_ms_int" CHECK(typeof("product_sale_rules"."updated_at_ms") = 'integer'),
	CONSTRAINT "chk_product_sale_rules_deleted_at_ms_int" CHECK("product_sale_rules"."deleted_at_ms" IS NULL OR typeof("product_sale_rules"."deleted_at_ms") = 'integer'),
	CONSTRAINT "chk_product_sale_rules_qty_step_int" CHECK("product_sale_rules"."qty_step" IS NULL OR typeof("product_sale_rules"."qty_step") = 'integer'),
	CONSTRAINT "chk_product_sale_rules_min_qty_int" CHECK("product_sale_rules"."min_qty" IS NULL OR typeof("product_sale_rules"."min_qty") = 'integer'),
	CONSTRAINT "chk_product_sale_rules_min_age" CHECK("product_sale_rules"."min_age" IS NULL OR "product_sale_rules"."min_age" BETWEEN 1 AND 99),
	CONSTRAINT "chk_product_sale_rules_qty_step_pos" CHECK("product_sale_rules"."qty_step" IS NULL OR "product_sale_rules"."qty_step" > 0),
	CONSTRAINT "chk_product_sale_rules_min_qty_pos" CHECK("product_sale_rules"."min_qty" IS NULL OR "product_sale_rules"."min_qty" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uidx_product_sale_rules_product` ON `product_sale_rules` (`organization_id`,`product_id`) WHERE "product_sale_rules"."deleted_at_ms" IS NULL;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_product_sale_rules_no_delete";--> statement-breakpoint
CREATE TRIGGER "trg_product_sale_rules_no_delete"
BEFORE DELETE ON "product_sale_rules"
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'ATTR table "product_sale_rules" forbids physical DELETE: use tombstone');
END;
