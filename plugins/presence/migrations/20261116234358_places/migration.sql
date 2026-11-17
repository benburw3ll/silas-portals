CREATE TABLE `presence_fixes` (
	`id` integer PRIMARY KEY,
	`lat` real NOT NULL,
	`lon` real NOT NULL,
	`accuracy_m` real,
	`live` integer NOT NULL,
	`place_id` text,
	`taken_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `presence_places` (
	`id` text PRIMARY KEY,
	`label` text NOT NULL,
	`lat` real NOT NULL,
	`lon` real NOT NULL,
	`radius_m` integer NOT NULL,
	`home` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `presence_changes` ADD `place_id` text;