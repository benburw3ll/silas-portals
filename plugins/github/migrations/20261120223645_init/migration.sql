CREATE TABLE `github_etags` (
	`url` text PRIMARY KEY,
	`etag` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `github_pulls` (
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`checks` text NOT NULL,
	`opened_at` text NOT NULL,
	`opened_day` text NOT NULL,
	`merged_at` text,
	`merged_day` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `github_pulls_pk` PRIMARY KEY(`repo`, `number`)
);
--> statement-breakpoint
CREATE TABLE `github_settings` (
	`id` integer PRIMARY KEY,
	`repos` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `github_snapshot` (
	`id` integer PRIMARY KEY,
	`json` text NOT NULL,
	`looked_at` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`refused` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `github_pulls_opened_day` ON `github_pulls` (`opened_day`);--> statement-breakpoint
CREATE INDEX `github_pulls_merged_day` ON `github_pulls` (`merged_day`);