CREATE TABLE `todo_shopping` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`quantity` integer DEFAULT 1 NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`bought_at` text
);
--> statement-breakpoint
CREATE INDEX `todo_shopping_status` ON `todo_shopping` (`status`);