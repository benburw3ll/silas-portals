CREATE TABLE `hue_holds` (
	`room` text PRIMARY KEY,
	`until` text NOT NULL,
	`lights` text,
	`created_at` text NOT NULL
);
