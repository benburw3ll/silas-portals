CREATE TABLE `presence_changes` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `presence_settings` (
	`id` integer PRIMARY KEY,
	`away_after_minutes` integer NOT NULL,
	`paused` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `presence_sightings` (
	`id` text PRIMARY KEY,
	`device_id` text NOT NULL UNIQUE,
	`seen_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `presence_changes_at` ON `presence_changes` (`at`);--> statement-breakpoint
CREATE INDEX `presence_sightings_seen_at` ON `presence_sightings` (`seen_at`);