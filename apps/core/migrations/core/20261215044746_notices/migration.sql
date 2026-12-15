CREATE TABLE `notices` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`strength` text NOT NULL,
	`score` real NOT NULL,
	`facts` text NOT NULL,
	`first` text NOT NULL,
	`last` text NOT NULL,
	`gone` text,
	`told_at` text,
	`answer` text,
	`answered_at` text,
	`proposal` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notices_key` ON `notices` (`key`);