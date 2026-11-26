CREATE TABLE `github_writes` (
	`id` text PRIMARY KEY,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`door` text NOT NULL,
	`kind` text NOT NULL,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`outcome` text NOT NULL,
	`status` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `github_writes_at` ON `github_writes` (`at`);