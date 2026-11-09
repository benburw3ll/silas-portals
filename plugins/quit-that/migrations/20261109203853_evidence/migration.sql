CREATE TABLE `quit_that_evidence` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`habit_id` text NOT NULL,
	`claim` text NOT NULL,
	`from_minutes` integer NOT NULL,
	`to_minutes` integer NOT NULL,
	`kind` text NOT NULL,
	`topic` text NOT NULL,
	`strength` text NOT NULL,
	`source_title` text NOT NULL,
	`source_year` integer NOT NULL,
	`source_url` text NOT NULL,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`reviewed_at` text,
	CONSTRAINT `fk_quit_that_evidence_habit_id_quit_that_habits_id_fk` FOREIGN KEY (`habit_id`) REFERENCES `quit_that_habits`(`id`)
);
--> statement-breakpoint
CREATE INDEX `quit_that_evidence_habit_status` ON `quit_that_evidence` (`habit_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `quit_that_evidence_claim_source` ON `quit_that_evidence` (`habit_id`,`claim`,`source_url`);