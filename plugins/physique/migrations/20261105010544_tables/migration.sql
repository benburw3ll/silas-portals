CREATE TABLE `physique_checkins` (
	`ord` integer PRIMARY KEY,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `physique_files` (
	`path` text PRIMARY KEY,
	`original` text NOT NULL,
	`view` text,
	`thumb` text
);
--> statement-breakpoint
CREATE TABLE `physique_inspiration` (
	`ord` integer PRIMARY KEY,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `physique_settings` (
	`id` integer PRIMARY KEY,
	`compare` integer,
	`prompt` text,
	`default_prompt` text,
	`default_focus` text,
	`consent_version` integer,
	`consent_at` text,
	`legacy_hash` text
);
