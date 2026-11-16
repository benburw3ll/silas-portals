CREATE TABLE `nudges` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`name` text NOT NULL,
	`portal` text NOT NULL,
	`key` text NOT NULL,
	`day` text NOT NULL,
	`state` text NOT NULL,
	`step` integer NOT NULL,
	`due_at` text,
	`started_at` text NOT NULL,
	`snoozed_until` text,
	`counted` integer NOT NULL,
	`locks` integer NOT NULL,
	`lock_open` integer NOT NULL,
	`lock_pending` integer NOT NULL,
	`unlock_owed` integer NOT NULL,
	`lock_action` text,
	`lock_room` text,
	`unlock_action` text,
	`outcome` text,
	`ended_by` text,
	`ended_at` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `nudges_name_key_day` ON `nudges` (`name`,`key`,`day`);--> statement-breakpoint
CREATE INDEX `nudges_state` ON `nudges` (`state`);