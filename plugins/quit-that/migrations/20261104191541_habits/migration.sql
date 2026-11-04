CREATE TABLE `quit_that_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`habit_id` text NOT NULL,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`check_in_id` text,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_quit_that_entries_habit_id_quit_that_habits_id_fk` FOREIGN KEY (`habit_id`) REFERENCES `quit_that_habits`(`id`)
);
--> statement-breakpoint
CREATE TABLE `quit_that_habits` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`aliases` text NOT NULL,
	`sort` integer NOT NULL,
	`start_limit` integer,
	`goal` integer NOT NULL,
	`step_by` integer NOT NULL,
	`step_every_days` integer NOT NULL,
	`plan_start` text NOT NULL,
	`benefits` text NOT NULL,
	`fresh_ai` integer NOT NULL,
	`created_at` text NOT NULL,
	`archived_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quit_that_entries_check_in` ON `quit_that_entries` (`habit_id`,`check_in_id`);--> statement-breakpoint
CREATE INDEX `quit_that_entries_habit_day` ON `quit_that_entries` (`habit_id`,`day`);