ALTER TABLE `meal_extras` ADD `cheat` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `meal_extras` ADD `foods` text;--> statement-breakpoint
ALTER TABLE `meal_fail_days` ADD `by_extras` integer DEFAULT true NOT NULL;