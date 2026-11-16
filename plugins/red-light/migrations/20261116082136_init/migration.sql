CREATE TABLE `red_light_runs` (
	`day` text NOT NULL,
	`nudge` text NOT NULL,
	`portal` text NOT NULL,
	`started_at` text,
	`ended_at` text,
	`outcome` text,
	`seconds` integer,
	`hinted` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `red_light_runs_pk` PRIMARY KEY(`nudge`, `day`)
);
--> statement-breakpoint
CREATE INDEX `red_light_runs_day` ON `red_light_runs` (`day`);