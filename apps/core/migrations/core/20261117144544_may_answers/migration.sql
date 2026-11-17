CREATE TABLE `may_answers` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`action` text NOT NULL,
	`answer` text NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `may_answers_action_at` ON `may_answers` (`action`,`at`);--> statement-breakpoint
CREATE INDEX `may_answers_at` ON `may_answers` (`at`);