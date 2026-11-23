CREATE TABLE `todo_room_photos` (
	`id` text PRIMARY KEY,
	`blob_id` text NOT NULL UNIQUE,
	`room_id` text,
	`day` text NOT NULL,
	`media_type` text NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`bytes` integer NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `todo_suggestions` ADD `photo_id` text;--> statement-breakpoint
ALTER TABLE `todo_suggestions` ADD `room_id` text;--> statement-breakpoint
ALTER TABLE `todo_suggestions` ADD `next_n` integer;--> statement-breakpoint
ALTER TABLE `todo_suggestions` ADD `closed_at` text;--> statement-breakpoint
CREATE INDEX `todo_room_photos_room` ON `todo_room_photos` (`room_id`);