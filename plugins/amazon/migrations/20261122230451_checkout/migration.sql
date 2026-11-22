CREATE TABLE `amazon_checkouts` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`host` text NOT NULL,
	`state` text NOT NULL,
	`ticket` text,
	`ran` integer NOT NULL,
	`stop` text,
	`units` integer NOT NULL,
	`estimate_minor` integer,
	`currency` text,
	`total_minor` integer,
	`count` integer,
	`card_check` text,
	`address_check` text,
	`count_check` text,
	`order_id` text,
	`created_at` text NOT NULL,
	`settled_at` text
);
