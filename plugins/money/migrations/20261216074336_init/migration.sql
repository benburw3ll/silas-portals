CREATE TABLE `money_cash_in` (
	`id` text PRIMARY KEY,
	`amount_cents` integer NOT NULL,
	`currency` text NOT NULL,
	`day` text NOT NULL,
	`state` text NOT NULL,
	`problem` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `money_cash_in_day` ON `money_cash_in` (`day`);