CREATE TABLE `assistant_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`channel` text NOT NULL,
	`chat` text NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `assistant_messages_chat` ON `assistant_messages` (`channel`,`chat`,`id`);