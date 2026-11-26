CREATE TABLE `automation_waits` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`automation` integer NOT NULL,
	`automation_at` text NOT NULL,
	`step` integer NOT NULL,
	`parked_at` text NOT NULL,
	`resume_at` text NOT NULL,
	`topic` text,
	`started_at` text NOT NULL,
	`trigger` text NOT NULL,
	`trigger_topic` text,
	`cause_id` text NOT NULL,
	`cause_kind` text NOT NULL,
	`depth` integer NOT NULL,
	`chain` text NOT NULL,
	`done` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `automation_waits_automation` ON `automation_waits` (`automation`);