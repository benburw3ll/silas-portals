CREATE TABLE `amazon_mail_check` (
	`id` integer PRIMARY KEY,
	`checked_at` text NOT NULL,
	`added` integer NOT NULL,
	`error` text,
	`reauth` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `amazon_mail_seen` (
	`message_id` text PRIMARY KEY,
	`received_at` text NOT NULL,
	`lines` integer NOT NULL,
	`seen_at` text NOT NULL
);
