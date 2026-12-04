ALTER TABLE `deals_hunts` ADD `amazon_read` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `deals_offers` ADD `signed_in` integer DEFAULT false NOT NULL;