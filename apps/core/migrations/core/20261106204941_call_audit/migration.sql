CREATE TABLE `call_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`at` text NOT NULL,
	`caller_kind` text NOT NULL,
	`caller_id` text NOT NULL,
	`action` text NOT NULL,
	`outcome` text NOT NULL,
	`ms` integer NOT NULL,
	`cause_id` text NOT NULL,
	`depth` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `call_audit_at` ON `call_audit` (`at`);