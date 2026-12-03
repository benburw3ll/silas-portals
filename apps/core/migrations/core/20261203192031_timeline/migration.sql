CREATE TABLE `timeline_events` (
	`id` text PRIMARY KEY,
	`portal` text NOT NULL,
	`kind` text NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`at` text NOT NULL,
	`day` text NOT NULL,
	`value` real,
	`unit` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `timeline_metrics` (
	`portal` text NOT NULL,
	`metric` text NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`day` text NOT NULL,
	`value` real NOT NULL,
	`unit` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `timeline_metrics_pk` PRIMARY KEY(`portal`, `metric`, `subject`, `day`)
);
--> statement-breakpoint
CREATE INDEX `timeline_events_portal_kind_day` ON `timeline_events` (`portal`,`kind`,`day`);--> statement-breakpoint
CREATE INDEX `timeline_events_portal_day` ON `timeline_events` (`portal`,`day`);--> statement-breakpoint
CREATE INDEX `timeline_events_at` ON `timeline_events` (`at`);--> statement-breakpoint
CREATE INDEX `timeline_metrics_portal_day` ON `timeline_metrics` (`portal`,`day`);