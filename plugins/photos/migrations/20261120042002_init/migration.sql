CREATE TABLE `photos_items` (
	`id` text PRIMARY KEY,
	`blob_id` text NOT NULL UNIQUE,
	`media_type` text NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`bytes` integer NOT NULL,
	`caption` text NOT NULL,
	`source` text NOT NULL,
	`file_name` text NOT NULL,
	`in_folder` integer NOT NULL,
	`day` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `photos_items_day` ON `photos_items` (`day`);