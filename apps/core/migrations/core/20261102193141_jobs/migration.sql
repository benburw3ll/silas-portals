CREATE TABLE `jobs` (
	`name` text PRIMARY KEY,
	`covered_until` text NOT NULL,
	`last_started_at` text,
	`last_finished_at` text,
	`last_status` text,
	`last_duration_ms` integer,
	`last_error` text
);
