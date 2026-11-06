CREATE TABLE `confirms` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`created` text NOT NULL,
	`expires` text NOT NULL,
	`state` text NOT NULL
);
