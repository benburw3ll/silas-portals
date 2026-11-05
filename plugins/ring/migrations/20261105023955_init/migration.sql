CREATE TABLE `ring_cameras` (
	`id` text PRIMARY KEY,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`model` text,
	`battery` real,
	`on_battery` integer NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ring_clips` (
	`event_id` text PRIMARY KEY,
	`blob_id` text NOT NULL,
	`saved_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ring_events` (
	`id` text PRIMARY KEY,
	`camera_id` text NOT NULL,
	`kind` text NOT NULL,
	`detection` text,
	`at` text NOT NULL,
	`recording` text,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ring_snapshots` (
	`camera_id` text PRIMARY KEY,
	`blob_id` text,
	`taken_at` text,
	`tried_at` text
);
--> statement-breakpoint
CREATE TABLE `ring_state` (
	`id` integer PRIMARY KEY,
	`connection` text NOT NULL,
	`since` text,
	`message` text,
	`read_at` text
);
--> statement-breakpoint
CREATE INDEX `ring_events_camera_at` ON `ring_events` (`camera_id`,`at`);