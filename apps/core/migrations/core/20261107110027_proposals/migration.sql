CREATE TABLE `proposal_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`proposal` integer NOT NULL,
	`at` text NOT NULL,
	`event` text NOT NULL,
	`where` text NOT NULL,
	`detail` text
);
--> statement-breakpoint
CREATE TABLE `proposals` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`kind` text NOT NULL,
	`portal` text,
	`from` text NOT NULL,
	`title` text NOT NULL,
	`why` text NOT NULL,
	`payload` text NOT NULL,
	`state` text NOT NULL,
	`created` text NOT NULL,
	`expires` text NOT NULL,
	`decided_at` text,
	`decided_where` text,
	`reason` text,
	`settled_at` text,
	`replaces` integer,
	`chat` integer,
	`message` integer
);
--> statement-breakpoint
CREATE INDEX `proposal_events_proposal` ON `proposal_events` (`proposal`);--> statement-breakpoint
CREATE INDEX `proposals_state` ON `proposals` (`state`);