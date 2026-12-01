CREATE TABLE `quit_that_lookups` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`habit_id` text NOT NULL,
	`product_id` integer,
	`name` text NOT NULL,
	`size` real,
	`size_name` text,
	`size_unit` text,
	`uses` integer NOT NULL,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`status` text NOT NULL,
	`scaled` integer DEFAULT false NOT NULL,
	`scaled_from` real,
	`dose` real,
	`concentration` real,
	`potency_percent` real,
	`effects` text,
	`source_title` text,
	`source_url` text,
	`source_year` integer,
	`reason` text,
	`usd` real DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`started_at` text,
	`settled_at` text,
	CONSTRAINT `fk_quit_that_lookups_habit_id_quit_that_habits_id_fk` FOREIGN KEY (`habit_id`) REFERENCES `quit_that_habits`(`id`),
	CONSTRAINT `fk_quit_that_lookups_product_id_quit_that_products_id_fk` FOREIGN KEY (`product_id`) REFERENCES `quit_that_products`(`id`)
);
--> statement-breakpoint
CREATE INDEX `quit_that_lookups_status` ON `quit_that_lookups` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `quit_that_lookups_habit` ON `quit_that_lookups` (`habit_id`,`status`);