CREATE TABLE `deals_shopping` (
	`id` text PRIMARY KEY,
	`pickup` integer,
	`area` text,
	`memberships` text NOT NULL,
	`wishes` text NOT NULL,
	`cashback` text NOT NULL,
	`cards` text NOT NULL,
	`sale_weeks` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `deals_stores` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`key` text NOT NULL,
	`shops` integer DEFAULT true NOT NULL,
	`ordered` integer,
	`free_delivery_min_minor` integer,
	`delivery_minor` integer,
	`currency` text,
	`pickup` integer DEFAULT false NOT NULL,
	`right_count` integer DEFAULT 0 NOT NULL,
	`wrong_count` integer DEFAULT 0 NOT NULL,
	`beaten_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deals_stores_key` ON `deals_stores` (`key`);