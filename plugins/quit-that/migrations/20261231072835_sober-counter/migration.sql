CREATE TABLE `quit_that_sober_counters` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`sort` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`archived_at` text
);
--> statement-breakpoint
CREATE TABLE `quit_that_sober_streaks` (
	`id` text PRIMARY KEY,
	`counter_id` text NOT NULL,
	`started_at` text NOT NULL,
	`start_day` text NOT NULL,
	`ended_at` text,
	`end_day` text,
	`confirmed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `fk_quit_that_sober_streaks_counter_id_quit_that_sober_counters_id_fk` FOREIGN KEY (`counter_id`) REFERENCES `quit_that_sober_counters`(`id`)
);
--> statement-breakpoint
CREATE INDEX `quit_that_sober_streaks_counter` ON `quit_that_sober_streaks` (`counter_id`,`started_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `quit_that_sober_streaks_open` ON `quit_that_sober_streaks` (`counter_id`) WHERE ended_at is null;