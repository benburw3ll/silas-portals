CREATE TABLE `assistant_turns` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`channel` text NOT NULL,
	`chat` text NOT NULL,
	`started_at` text NOT NULL,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`asked` text NOT NULL,
	`answer` text,
	`stop` text NOT NULL,
	`started` integer NOT NULL,
	`late` integer NOT NULL,
	`outside` integer NOT NULL,
	`after_outside` integer NOT NULL,
	`portals` text,
	`deferred` text,
	`not_attached` text,
	`picked` text,
	`route` text,
	`models` text NOT NULL,
	`rounds` integer NOT NULL,
	`ran` text,
	`held` text,
	`plan` integer,
	`searches` integer,
	`usd` real NOT NULL,
	`ms` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `assistant_turns_chat` ON `assistant_turns` (`channel`,`chat`,`id`);--> statement-breakpoint
CREATE INDEX `assistant_turns_day` ON `assistant_turns` (`day`);