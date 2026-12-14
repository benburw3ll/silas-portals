CREATE TABLE `todo_daily` (
	`id` text PRIMARY KEY,
	`title` text NOT NULL,
	`sort` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`removed_at` text
);
--> statement-breakpoint
CREATE TABLE `todo_daily_ticks` (
	`item_id` text NOT NULL,
	`day` text NOT NULL,
	`done_at` text NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `todo_daily_ticks_pk` PRIMARY KEY(`item_id`, `day`)
);
--> statement-breakpoint
CREATE INDEX `todo_daily_ticks_day` ON `todo_daily_ticks` (`day`);