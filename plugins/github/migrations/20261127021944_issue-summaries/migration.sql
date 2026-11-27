CREATE TABLE `github_issue_summaries` (
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`summary` text NOT NULL,
	`issue_updated_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `github_issue_summaries_pk` PRIMARY KEY(`repo`, `number`)
);
