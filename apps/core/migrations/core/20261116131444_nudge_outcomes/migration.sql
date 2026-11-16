CREATE TABLE `nudge_outcomes` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`name` text NOT NULL,
	`portal` text NOT NULL,
	`day` text NOT NULL,
	`weekday` integer NOT NULL,
	`run` integer,
	`first_sent_at` text,
	`hour` integer,
	`steps` integer DEFAULT 0 NOT NULL,
	`snoozes` integer DEFAULT 0 NOT NULL,
	`outcome` text,
	`resolved_by` text,
	`seconds` integer,
	`held` text,
	`locked_at` text,
	`locked_seconds` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `nudge_outcomes_name_day` ON `nudge_outcomes` (`name`,`day`);--> statement-breakpoint
CREATE INDEX `nudge_outcomes_day` ON `nudge_outcomes` (`day`);--> statement-breakpoint
CREATE INDEX `nudge_outcomes_run` ON `nudge_outcomes` (`run`);