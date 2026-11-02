CREATE TABLE `settings` (
	`owner` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `settings_pk` PRIMARY KEY(`owner`, `key`)
);
