CREATE TABLE `hue_effects` (
	`room` text PRIMARY KEY,
	`effect` text NOT NULL,
	`theme` text,
	`speed` text NOT NULL,
	`started_at` text NOT NULL,
	`ends_at` text,
	`snapshot` text NOT NULL,
	`state` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `hue_themes` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`colors` text NOT NULL,
	`kelvin` integer NOT NULL,
	`brightness` integer NOT NULL,
	`updated_at` text NOT NULL
);
