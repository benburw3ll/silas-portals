CREATE TABLE `tokens` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`hash` text NOT NULL UNIQUE,
	`scopes` text NOT NULL,
	`created_at` text NOT NULL
);
