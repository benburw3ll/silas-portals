CREATE TABLE `amazon_wishes` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`words` text NOT NULL,
	`quantity` integer NOT NULL,
	`max_minor` integer,
	`currency` text,
	`note` text,
	`state` text NOT NULL,
	`candidates` text DEFAULT '[]' NOT NULL,
	`asked_via` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `amazon_basket` ADD `state` text DEFAULT 'added' NOT NULL;--> statement-breakpoint
ALTER TABLE `amazon_basket` ADD `why` text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE `amazon_basket` ADD `price_minor` integer;--> statement-breakpoint
ALTER TABLE `amazon_basket` ADD `currency` text;--> statement-breakpoint
ALTER TABLE `amazon_basket` ADD `sent_at` text;