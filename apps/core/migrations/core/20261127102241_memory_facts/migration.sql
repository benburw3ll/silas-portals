CREATE TABLE `memory_facts` (
	`id` text PRIMARY KEY,
	`text` text NOT NULL,
	`portal` text NOT NULL,
	`source` text NOT NULL,
	`confidence` real NOT NULL,
	`sensitivity` text NOT NULL,
	`created_at` text NOT NULL,
	`last_confirmed_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`pinned` integer NOT NULL,
	`proposal` integer,
	`finding` text
);
--> statement-breakpoint
CREATE INDEX `memory_facts_portal` ON `memory_facts` (`portal`);--> statement-breakpoint
CREATE INDEX `memory_facts_pinned` ON `memory_facts` (`pinned`);