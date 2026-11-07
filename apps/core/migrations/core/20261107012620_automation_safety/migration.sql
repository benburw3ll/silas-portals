CREATE TABLE `automation_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`automation` integer NOT NULL,
	`at` text NOT NULL,
	`trigger` text NOT NULL,
	`topic` text,
	`cause_id` text NOT NULL,
	`depth` integer NOT NULL,
	`outcome` text NOT NULL,
	`actions` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `automations` ADD `skips_condition` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `skips_cooldown` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `skips_hourly` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `skips_global` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `skips_running` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `last_skip_at` text;--> statement-breakpoint
ALTER TABLE `automations` ADD `last_skip_reason` text;--> statement-breakpoint
CREATE INDEX `automation_runs_automation` ON `automation_runs` (`automation`,`id`);--> statement-breakpoint
CREATE INDEX `automation_runs_at` ON `automation_runs` (`at`);