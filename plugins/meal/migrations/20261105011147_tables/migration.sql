CREATE TABLE `meal_checks` (
	`day` text NOT NULL,
	`item` text NOT NULL,
	`done` integer NOT NULL,
	`checked_at` text,
	CONSTRAINT `meal_checks_pk` PRIMARY KEY(`day`, `item`)
);
--> statement-breakpoint
CREATE TABLE `meal_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`date` text NOT NULL,
	`record` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `meal_perfect` (
	`date` text PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE `meal_plan_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`saved_at` text NOT NULL,
	`source` text NOT NULL,
	`plan` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `meal_state` (
	`id` integer PRIMARY KEY,
	`week` text NOT NULL,
	`cur` text NOT NULL,
	`split` text NOT NULL,
	`trained` text NOT NULL,
	`left` real,
	`top` real
);
