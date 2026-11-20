CREATE TABLE `physique_progress_reads` (
	`week_of` text PRIMARY KEY,
	`data` text NOT NULL,
	`judged_at` text NOT NULL,
	`model` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `physique_settings` ADD `progress_auto` integer;