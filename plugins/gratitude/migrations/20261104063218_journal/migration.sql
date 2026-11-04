CREATE TABLE `gratitude_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`day` text NOT NULL,
	`slot` integer NOT NULL,
	`text` text NOT NULL,
	`correction` integer NOT NULL,
	`saved_at` text,
	`saved_at_text` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `gratitude_prompts` (
	`day` text PRIMARY KEY,
	`prompts` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `gratitude_reflections` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`day` text NOT NULL,
	`saved_at` text NOT NULL UNIQUE,
	`count` integer NOT NULL,
	`model` text,
	`reflection` text NOT NULL,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `gratitude_entries_day` ON `gratitude_entries` (`day`);