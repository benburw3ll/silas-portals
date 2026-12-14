ALTER TABLE `red_light_runs` ADD `key` text DEFAULT '' NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `red_light_runs_rebuild` (
	`day` text NOT NULL,
	`nudge` text NOT NULL,
	`key` text DEFAULT '' NOT NULL,
	`portal` text NOT NULL,
	`started_at` text,
	`ended_at` text,
	`outcome` text,
	`seconds` integer,
	`hinted` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `red_light_runs_pk` PRIMARY KEY(`nudge`, `key`, `day`)
);
--> statement-breakpoint
INSERT INTO `red_light_runs_rebuild`(`day`, `nudge`, `portal`, `started_at`, `ended_at`, `outcome`, `seconds`, `hinted`, `created_at`, `updated_at`) SELECT `day`, `nudge`, `portal`, `started_at`, `ended_at`, `outcome`, `seconds`, `hinted`, `created_at`, `updated_at` FROM `red_light_runs`;--> statement-breakpoint
DROP TABLE `red_light_runs`;--> statement-breakpoint
ALTER TABLE `red_light_runs_rebuild` RENAME TO `red_light_runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `red_light_runs_day` ON `red_light_runs` (`day`);