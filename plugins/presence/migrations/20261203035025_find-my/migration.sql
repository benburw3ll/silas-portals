CREATE TABLE `presence_item_changes` (
	`id` text PRIMARY KEY,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`place_id` text NOT NULL,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `presence_item_reports` (
	`id` text PRIMARY KEY,
	`item_id` text NOT NULL UNIQUE,
	`lat` real NOT NULL,
	`lon` real NOT NULL,
	`accuracy_m` real,
	`reported_at` text NOT NULL,
	`place_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `presence_items` (
	`id` text PRIMARY KEY,
	`label` text NOT NULL,
	`added_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `find_my_minutes` integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `items_minutes` integer DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `phone_device_id` text;--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `phone_pulled_at` text;--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `items_asked_at` text;--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `apple_phone_reauth` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `apple_items_reauth` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `presence_item_changes_at` ON `presence_item_changes` (`at`);--> statement-breakpoint
CREATE INDEX `presence_item_changes_item` ON `presence_item_changes` (`item_id`,`at`);--> statement-breakpoint
CREATE INDEX `presence_item_reports_reported_at` ON `presence_item_reports` (`reported_at`);