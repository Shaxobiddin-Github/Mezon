CREATE TABLE `loyalty_ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`store_id` text NOT NULL,
	`device_id` text NOT NULL,
	`hlc` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`customer_id` text NOT NULL,
	`entry_type` text NOT NULL,
	`points` integer NOT NULL,
	`sale_id` text,
	`return_id` text,
	`created_by_user_id` text NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`return_id`) REFERENCES `returns`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_loyalty_ledger_hlc_len" CHECK(length("loyalty_ledger"."hlc") = 58),
	CONSTRAINT "chk_loyalty_ledger_created_at_ms_int" CHECK(typeof("loyalty_ledger"."created_at_ms") = 'integer'),
	CONSTRAINT "chk_loyalty_ledger_points_int" CHECK(typeof("loyalty_ledger"."points") = 'integer'),
	CONSTRAINT "chk_loyalty_ledger_entry_type" CHECK("loyalty_ledger"."entry_type" IN ('earn', 'redeem', 'void_reverse', 'return_reverse', 'adjust')),
	CONSTRAINT "chk_loyalty_ledger_points_nonzero" CHECK("loyalty_ledger"."points" <> 0)
);
--> statement-breakpoint
CREATE INDEX `idx_loyalty_ledger_org_customer` ON `loyalty_ledger` (`organization_id`,`customer_id`);--> statement-breakpoint
CREATE INDEX `idx_loyalty_ledger_org_sale` ON `loyalty_ledger` (`organization_id`,`sale_id`) WHERE "loyalty_ledger"."sale_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `local_hub_config` ADD `loyalty_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `local_hub_config` ADD `loyalty_earn_bp` integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE `local_hub_config` ADD `loyalty_max_redeem_bp` integer DEFAULT 5000 NOT NULL;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_loyalty_ledger_no_update";--> statement-breakpoint
CREATE TRIGGER "trg_loyalty_ledger_no_update"
BEFORE UPDATE ON "loyalty_ledger"
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'FACT table "loyalty_ledger" is immutable: UPDATE is forbidden');
END;--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_loyalty_ledger_no_delete";--> statement-breakpoint
CREATE TRIGGER "trg_loyalty_ledger_no_delete"
BEFORE DELETE ON "loyalty_ledger"
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'FACT table "loyalty_ledger" forbids physical DELETE: use tombstone');
END;
