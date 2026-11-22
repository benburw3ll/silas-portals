CREATE TABLE `amazon_orders` (
	`order_id` text PRIMARY KEY,
	`ordered_at` text NOT NULL,
	`day` text NOT NULL,
	`total_minor` integer,
	`currency` text,
	`status` text NOT NULL,
	`expected_day` text,
	`delivered_day` text,
	`store` text,
	`source` text NOT NULL,
	`seen_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `amazon_state` (
	`key` text PRIMARY KEY,
	`value` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `amazon_lines` ADD `source` text DEFAULT 'export' NOT NULL;--> statement-breakpoint
ALTER TABLE `amazon_lines` ADD `image` text;--> statement-breakpoint
-- Every order already imported gets its row: the export is history, so an order whose lines
-- were all cancelled is cancelled and any other is delivered (ADR-0051). Totals come with the
-- next import, which reads the export's Total Owed.
INSERT INTO `amazon_orders` (`order_id`, `ordered_at`, `day`, `total_minor`, `currency`, `status`, `expected_day`, `delivered_day`, `store`, `source`, `seen_at`, `created_at`, `updated_at`) SELECT `order_id`, min(`ordered_at`), min(`day`), NULL, max(`currency`), CASE WHEN sum(CASE WHEN lower(trim(coalesce(`status`, ''))) IN ('cancelled', 'canceled') THEN 0 ELSE 1 END) = 0 THEN 'cancelled' ELSE 'delivered' END, NULL, NULL, NULL, 'export', max(`updated_at`), min(`created_at`), max(`updated_at`) FROM `amazon_lines` GROUP BY `order_id`;
