CREATE TABLE `meal_extras` (
	`id` text PRIMARY KEY,
	`day` text NOT NULL,
	`food` text NOT NULL,
	`reason` text,
	`eaten_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `meal_extras_day` ON `meal_extras` (`day`);