CREATE TABLE `amazon_basket` (
	`asin` text PRIMARY KEY,
	`name` text NOT NULL,
	`quantity` integer NOT NULL,
	`query` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `amazon_lines` (
	`order_id` text NOT NULL,
	`asin` text NOT NULL,
	`name` text NOT NULL,
	`quantity` integer NOT NULL,
	`unit_price_minor` integer,
	`currency` text,
	`status` text,
	`website` text,
	`ordered_at` text NOT NULL,
	`day` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `amazon_lines_pk` PRIMARY KEY(`order_id`, `asin`)
);
