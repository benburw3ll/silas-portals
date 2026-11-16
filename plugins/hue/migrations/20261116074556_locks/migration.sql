CREATE TABLE `hue_lock_rooms` (
	`room` text PRIMARY KEY,
	`snapshot` text NOT NULL,
	`taken_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `hue_locks` (
	`key` text PRIMARY KEY,
	`room` text NOT NULL,
	`started_at` text NOT NULL,
	`fade_minutes` integer NOT NULL,
	`colour` text NOT NULL,
	`state` text NOT NULL,
	`restore_until` text
);
