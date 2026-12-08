ALTER TABLE `deals_hunts` ADD `left_out` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `deals_offers` ADD `condition` text DEFAULT 'new' NOT NULL;