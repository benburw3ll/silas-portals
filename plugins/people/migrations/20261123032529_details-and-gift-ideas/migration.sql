CREATE TABLE `people_details` (
	`id` text PRIMARY KEY,
	`person_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text,
	`value` text NOT NULL,
	`sort` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `people_gift_ideas` (
	`id` text PRIMARY KEY,
	`person_id` text NOT NULL,
	`day` text NOT NULL,
	`ideas` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `people_details_person` ON `people_details` (`person_id`,`kind`,`sort`);--> statement-breakpoint
CREATE UNIQUE INDEX `people_gift_ideas_person_day` ON `people_gift_ideas` (`person_id`,`day`);--> statement-breakpoint
-- #1125: notes are plain. Every gift idea becomes a note, its text and day kept.
UPDATE `people_notes` SET `kind` = 'note' WHERE `kind` = 'gift';
