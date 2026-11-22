CREATE TABLE `amazon_unread` (
	`order_id` text PRIMARY KEY,
	`ordered_at` text NOT NULL,
	`day` text NOT NULL,
	`store` text,
	`reason` text NOT NULL,
	`seen_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
