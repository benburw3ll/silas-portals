CREATE TABLE `github_board_cards` (
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`position` integer NOT NULL,
	`item` integer NOT NULL,
	`item_node` text NOT NULL,
	`code` text,
	`title` text NOT NULL,
	`milestone` integer,
	`lane` text,
	`closed` integer NOT NULL,
	`total` integer NOT NULL,
	`waits_on_owner` integer DEFAULT false NOT NULL,
	`due_on` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `github_board_cards_pk` PRIMARY KEY(`repo`, `number`)
);
--> statement-breakpoint
CREATE TABLE `github_board_issues` (
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`card` integer NOT NULL,
	`issue_id` integer NOT NULL,
	`position` integer NOT NULL,
	`title` text NOT NULL,
	`open` integer NOT NULL,
	`opened_at` text NOT NULL,
	`milestone` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `github_board_issues_pk` PRIMARY KEY(`repo`, `number`)
);
--> statement-breakpoint
CREATE TABLE `github_boards` (
	`repo` text PRIMARY KEY,
	`position` integer NOT NULL,
	`project` integer NOT NULL,
	`project_node` text NOT NULL,
	`lane_field` integer,
	`lanes` text NOT NULL,
	`milestones` text NOT NULL,
	`waiting` text NOT NULL,
	`waits_on_owner` integer DEFAULT false NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `github_settings` ADD `card_label` text;--> statement-breakpoint
ALTER TABLE `github_settings` ADD `lane_field` text;--> statement-breakpoint
ALTER TABLE `github_settings` ADD `waiting_status` text;--> statement-breakpoint
ALTER TABLE `github_snapshot` ADD `boards_at` text;--> statement-breakpoint
ALTER TABLE `github_snapshot` ADD `boards_error` text;--> statement-breakpoint
CREATE INDEX `github_board_cards_order` ON `github_board_cards` (`repo`,`position`);--> statement-breakpoint
CREATE INDEX `github_board_issues_order` ON `github_board_issues` (`repo`,`card`,`position`);