CREATE TABLE `alerts` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`name` text NOT NULL,
	`key` text NOT NULL,
	`state` text NOT NULL,
	`sent_at` text NOT NULL,
	`snoozed_until` text,
	`muted` integer NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alerts_name_key` ON `alerts` (`name`,`key`);