CREATE TABLE `telegram_updates` (
	`id` integer PRIMARY KEY,
	`payload` text,
	`received` text NOT NULL,
	`backlog` integer NOT NULL,
	`state` text NOT NULL,
	`ran` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `telegram_updates_state` ON `telegram_updates` (`state`);