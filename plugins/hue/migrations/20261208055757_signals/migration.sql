CREATE TABLE `hue_signal_lights` (
	`light` text PRIMARY KEY,
	`key` text NOT NULL,
	`snapshot` text,
	`kept` text,
	`shown_at` text
);
--> statement-breakpoint
CREATE TABLE `hue_signals` (
	`key` text PRIMARY KEY,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`colour` text NOT NULL,
	`show` text NOT NULL,
	`until` text,
	`started_at` text NOT NULL
);
