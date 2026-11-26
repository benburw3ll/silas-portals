CREATE TABLE `assistant_marks` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`turn` integer NOT NULL,
	`kind` text NOT NULL,
	`detail` text NOT NULL,
	`finding` integer,
	`created_at` text NOT NULL,
	`done_at` text,
	`done` text,
	`ref` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assistant_marks_turn_kind_detail` ON `assistant_marks` (`turn`,`kind`,`detail`);--> statement-breakpoint
CREATE INDEX `assistant_marks_turn` ON `assistant_marks` (`turn`);--> statement-breakpoint
CREATE INDEX `assistant_marks_done` ON `assistant_marks` (`done_at`);