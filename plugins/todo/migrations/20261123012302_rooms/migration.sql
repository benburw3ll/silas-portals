CREATE TABLE `todo_rooms` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`sort` integer NOT NULL,
	`cued_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `todo_settings` ADD `room_quiet_days` integer DEFAULT 14 NOT NULL;--> statement-breakpoint
ALTER TABLE `todo_tasks` ADD `room_id` text;--> statement-breakpoint
CREATE INDEX `todo_tasks_room` ON `todo_tasks` (`room_id`);