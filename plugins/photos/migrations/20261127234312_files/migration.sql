ALTER TABLE `photos_items` ADD `kind` text DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos_items` ADD `name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos_items` ADD `seconds` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `photos_items_kind` ON `photos_items` (`kind`);