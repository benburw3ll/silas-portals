CREATE TABLE `findings` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`text` text NOT NULL,
	`source` text NOT NULL,
	`capture` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `findings_created` ON `findings` (`created_at`);