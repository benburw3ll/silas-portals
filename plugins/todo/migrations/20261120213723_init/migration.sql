CREATE TABLE `todo_areas` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`sort` integer NOT NULL,
	`minutes` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `todo_days` (
	`day` text PRIMARY KEY,
	`lanes` text,
	`closed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `todo_insights` (
	`id` text PRIMARY KEY,
	`body` text NOT NULL,
	`model` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `todo_notes` (
	`id` text PRIMARY KEY,
	`text` text NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `todo_sessions` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`task_id` text,
	`area_id` text,
	`title` text NOT NULL,
	`day` text NOT NULL,
	`started_at` text NOT NULL,
	`planned_minutes` integer NOT NULL,
	`ends_at` text NOT NULL,
	`ended_at` text,
	`outcome` text,
	`time_up_at` text,
	`over_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `todo_settings` (
	`id` integer PRIMARY KEY,
	`block_minutes` integer NOT NULL,
	`break_minutes` integer NOT NULL,
	`chime` integer NOT NULL,
	`day_cap` integer,
	`muted` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `todo_suggestions` (
	`id` text PRIMARY KEY,
	`source` text NOT NULL,
	`summary` text NOT NULL,
	`tips` text NOT NULL,
	`tasks` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`added_at` text
);
--> statement-breakpoint
CREATE TABLE `todo_tasks` (
	`id` text PRIMARY KEY,
	`title` text NOT NULL,
	`area_id` text,
	`minutes` integer,
	`note` text DEFAULT '' NOT NULL,
	`repeat_days` integer,
	`not_before` text,
	`status` text NOT NULL,
	`not_now_on` text,
	`not_now_count` integer DEFAULT 0 NOT NULL,
	`skip_days` integer DEFAULT 0 NOT NULL,
	`stuck` integer DEFAULT 0 NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`done_at` text
);
--> statement-breakpoint
CREATE INDEX `todo_sessions_day` ON `todo_sessions` (`day`);--> statement-breakpoint
CREATE INDEX `todo_tasks_status` ON `todo_tasks` (`status`);