ALTER TABLE `quit_that_entries` ADD `amount` real;--> statement-breakpoint
ALTER TABLE `quit_that_entries` ADD `method` text;--> statement-breakpoint
ALTER TABLE `quit_that_habits` ADD `amount_unit` text;--> statement-breakpoint
ALTER TABLE `quit_that_habits` ADD `presets` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `quit_that_habits` ADD `limit_by` text DEFAULT 'uses' NOT NULL;