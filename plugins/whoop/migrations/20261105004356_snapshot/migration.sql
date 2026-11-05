CREATE TABLE `whoop_snapshot` (
	`id` integer PRIMARY KEY,
	`json` text NOT NULL,
	`source` text NOT NULL,
	`saved_at` text NOT NULL,
	`legacy_hash` text
);
