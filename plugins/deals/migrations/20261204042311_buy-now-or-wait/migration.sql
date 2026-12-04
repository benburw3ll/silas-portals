CREATE TABLE `deals_amazon_prices` (
	`id` text PRIMARY KEY,
	`item_id` text NOT NULL,
	`day` text NOT NULL,
	`price_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`seen_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `deals_hunts` ADD `timing` text;--> statement-breakpoint
CREATE UNIQUE INDEX `deals_amazon_prices_item_day` ON `deals_amazon_prices` (`item_id`,`day`);