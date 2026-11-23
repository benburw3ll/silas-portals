CREATE TABLE `people_circles` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`sort` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `people_notes` (
	`id` text PRIMARY KEY,
	`person_id` text NOT NULL,
	`text` text NOT NULL,
	`kind` text NOT NULL,
	`day` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `people_people` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`nickname` text,
	`circle_id` text,
	`how_met` text,
	`met_on` text,
	`birthday_month` integer,
	`birthday_day` integer,
	`birth_year` integer,
	`remind` integer DEFAULT true NOT NULL,
	`source` text NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "people_people_birthday" CHECK((birthday_month IS NULL AND birthday_day IS NULL) OR (birthday_month IS NOT NULL AND birthday_day IS NOT NULL AND birthday_month BETWEEN 1 AND 12 AND birthday_day BETWEEN 1 AND CASE WHEN birthday_month = 2 THEN 29 WHEN birthday_month IN (4, 6, 9, 11) THEN 30 ELSE 31 END)),
	CONSTRAINT "people_people_birth_year" CHECK(birth_year IS NULL OR birthday_month IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `people_circles_name_key` ON `people_circles` (`name_key`);--> statement-breakpoint
CREATE INDEX `people_notes_person` ON `people_notes` (`person_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `people_people_circle` ON `people_people` (`circle_id`);