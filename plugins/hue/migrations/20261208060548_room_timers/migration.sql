CREATE TABLE `hue_room_timers` (
	`room` text PRIMARY KEY,
	`off_after_minutes` integer NOT NULL,
	`warn_minutes` integer NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `hue_onsince` ADD `kept_at` text;