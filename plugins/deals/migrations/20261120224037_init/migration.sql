CREATE TABLE `deals_hunts` (
	`id` text PRIMARY KEY,
	`query` text NOT NULL,
	`item_id` text,
	`depth` text NOT NULL,
	`generics` integer DEFAULT true NOT NULL,
	`status` text NOT NULL,
	`asked_via` text NOT NULL,
	`baseline_price_minor` integer,
	`currency` text,
	`baseline_store` text,
	`baseline_size` text,
	`summary` text,
	`searches` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`error` text,
	`tries` integer DEFAULT 0 NOT NULL,
	`started_at` text,
	`finished_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `deals_items` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`key` text NOT NULL,
	`brand` text,
	`size` text,
	`store` text,
	`url` text,
	`asin` text,
	`last_price_minor` integer,
	`currency` text,
	`bought` integer DEFAULT 0 NOT NULL,
	`last_bought_at` text,
	`every_days` real,
	`watch` integer DEFAULT false NOT NULL,
	`source` text NOT NULL,
	`last_hunt_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `deals_offers` (
	`id` text PRIMARY KEY,
	`hunt_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`store` text NOT NULL,
	`url` text,
	`price_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`shipping_minor` integer,
	`coupon` text,
	`landed_minor` integer,
	`size` text,
	`quality` text NOT NULL,
	`why` text NOT NULL,
	`confidence` integer NOT NULL,
	`rank` integer NOT NULL,
	`verdict` text,
	`verdict_why` text,
	`seen_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `deals_purchases` (
	`id` text PRIMARY KEY,
	`item_id` text NOT NULL,
	`store` text,
	`price_minor` integer,
	`currency` text,
	`quantity` integer DEFAULT 1 NOT NULL,
	`size` text,
	`bought_at` text NOT NULL,
	`day` text NOT NULL,
	`source` text NOT NULL,
	`ref` text,
	`receipt_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `deals_receipts` (
	`id` text PRIMARY KEY,
	`store` text,
	`total_minor` integer,
	`currency` text,
	`bought_at` text,
	`day` text,
	`lines` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `deals_hunts_status` ON `deals_hunts` (`status`);--> statement-breakpoint
CREATE INDEX `deals_hunts_item` ON `deals_hunts` (`item_id`);--> statement-breakpoint
CREATE INDEX `deals_items_key` ON `deals_items` (`key`);--> statement-breakpoint
CREATE INDEX `deals_offers_hunt` ON `deals_offers` (`hunt_id`);--> statement-breakpoint
CREATE INDEX `deals_purchases_item` ON `deals_purchases` (`item_id`);--> statement-breakpoint
CREATE INDEX `deals_purchases_ref` ON `deals_purchases` (`ref`);