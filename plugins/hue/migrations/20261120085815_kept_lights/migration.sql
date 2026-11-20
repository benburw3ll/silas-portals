CREATE TABLE `hue_kept_lights` (
	`light` text PRIMARY KEY,
	`snapshot` text NOT NULL,
	`seen` text NOT NULL,
	`kept_at` text NOT NULL,
	`until` text NOT NULL
);
