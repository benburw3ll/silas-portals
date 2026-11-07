CREATE TABLE `automations` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`key` text NOT NULL,
	`owner` text NOT NULL,
	`source` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`spec` text NOT NULL,
	`params` text NOT NULL,
	`on` integer DEFAULT false NOT NULL,
	`gone` integer DEFAULT false NOT NULL,
	`last_fired_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `automations_key` ON `automations` (`key`);