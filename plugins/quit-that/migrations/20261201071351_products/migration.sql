CREATE TABLE `quit_that_products` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`habit_id` text NOT NULL,
	`name` text NOT NULL,
	`aliases` text NOT NULL,
	`size_unit` text NOT NULL,
	`concentration` real NOT NULL,
	`potency_percent` real,
	`sizes` text NOT NULL,
	`effects` text,
	`effects_by` text,
	`basis` text NOT NULL,
	`source_title` text,
	`source_url` text,
	`source_year` integer,
	`sort` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`archived_at` text,
	CONSTRAINT `fk_quit_that_products_habit_id_quit_that_habits_id_fk` FOREIGN KEY (`habit_id`) REFERENCES `quit_that_habits`(`id`)
);
--> statement-breakpoint
ALTER TABLE `quit_that_entries` ADD `product_id` integer REFERENCES quit_that_products(id);--> statement-breakpoint
ALTER TABLE `quit_that_entries` ADD `size` real;--> statement-breakpoint
ALTER TABLE `quit_that_habits` ADD `by_potency` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `quit_that_products_habit` ON `quit_that_products` (`habit_id`,`sort`);--> statement-breakpoint
-- Each habit's presets become its products, in their order (#1356): one piece a size, whose dose
-- is the preset's amount, the owner's own figure. From the rows' own values and no clock, so it
-- runs the same on every home. The presets column stays as it was; nothing writes it again.
INSERT INTO `quit_that_products` (`habit_id`, `name`, `aliases`, `size_unit`, `concentration`, `potency_percent`, `sizes`, `effects`, `effects_by`, `basis`, `source_title`, `source_url`, `source_year`, `sort`, `created_at`, `updated_at`, `archived_at`) SELECT h.`id`, json_extract(p.`value`, '$.name'), '[]', 'piece', json_extract(p.`value`, '$.amount'), NULL, '[{"size":1,"name":null,"dose":null}]', NULL, NULL, 'owner', NULL, NULL, NULL, p.`key`, h.`created_at`, h.`created_at`, NULL FROM `quit_that_habits` h, json_each(h.`presets`) p ORDER BY h.`id`, p.`key`;--> statement-breakpoint
-- A use logged with a preset links to its product at a size of one piece; its amount and method
-- stay as logged.
UPDATE `quit_that_entries` SET `product_id` = (SELECT pr.`id` FROM `quit_that_products` pr WHERE pr.`habit_id` = `quit_that_entries`.`habit_id` AND lower(pr.`name`) = lower(`quit_that_entries`.`method`) ORDER BY pr.`sort` LIMIT 1), `size` = 1 WHERE `kind` = 'had' AND `method` IS NOT NULL AND EXISTS (SELECT 1 FROM `quit_that_products` pr WHERE pr.`habit_id` = `quit_that_entries`.`habit_id` AND lower(pr.`name`) = lower(`quit_that_entries`.`method`));