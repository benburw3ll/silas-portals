CREATE TABLE `activity_apps` (
	`id` text PRIMARY KEY,
	`label` text NOT NULL,
	`group_id` text,
	`exes` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `activity_groups` (
	`id` text PRIMARY KEY,
	`label` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `activity_spans` (
	`id` text PRIMARY KEY,
	`app_id` text NOT NULL,
	`group_id` text,
	`from_at` text NOT NULL,
	`to_at` text NOT NULL,
	`day` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `activity_state` (
	`id` text PRIMARY KEY,
	`paused` integer DEFAULT false NOT NULL,
	`titles` integer DEFAULT false NOT NULL,
	`idle_after_minutes` integer DEFAULT 5 NOT NULL,
	`last_at` text,
	`locked` integer DEFAULT false NOT NULL,
	`idle` integer DEFAULT false NOT NULL,
	`app_id` text,
	`span_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `activity_titles` (
	`id` text PRIMARY KEY,
	`at` text NOT NULL,
	`title` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `activity_spans_day` ON `activity_spans` (`day`);--> statement-breakpoint
CREATE INDEX `activity_spans_to` ON `activity_spans` (`to_at`);--> statement-breakpoint
CREATE INDEX `activity_titles_at` ON `activity_titles` (`at`);