CREATE TABLE `deals_offer_discounts` (
	`id` text PRIMARY KEY,
	`offer_id` text NOT NULL,
	`position` integer NOT NULL,
	`layer` text NOT NULL,
	`label` text NOT NULL,
	`amount_minor` integer,
	`pct` real,
	`cap_minor` integer,
	`min_order_minor` integer,
	`first_order` integer DEFAULT false NOT NULL,
	`new_customer` integer DEFAULT false NOT NULL,
	`channel` text NOT NULL,
	`when` text NOT NULL,
	`expires_on` text,
	`source` text,
	`applies` integer NOT NULL,
	`off_minor` integer,
	`why` text,
	`needs_minor` integer,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `deals_offers` ADD `after_minor` integer;--> statement-breakpoint
ALTER TABLE `deals_offers` ADD `repeat_minor` integer;--> statement-breakpoint
CREATE INDEX `deals_offer_discounts_offer` ON `deals_offer_discounts` (`offer_id`);