CREATE TABLE `amazon_fills` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`state` text NOT NULL,
	`via` text NOT NULL,
	`lines` text NOT NULL,
	`settled` text DEFAULT '[]' NOT NULL,
	`ended` text,
	`start` text NOT NULL,
	`started_at` text NOT NULL,
	`day` text NOT NULL,
	`ended_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `amazon_fills_one_running` ON `amazon_fills` (`state`) WHERE "amazon_fills"."state" = 'running';--> statement-breakpoint
-- #1331: `sent` meant "links handed over" until now. A line stays sent only when a checkout act
-- was made at or after it was sent (that act could have reached a cart); every other one only had
-- its links handed over, so it is `linked` and the next confirm takes it again.
UPDATE `amazon_basket` SET `state` = 'linked' WHERE `state` = 'sent' AND NOT EXISTS (SELECT 1 FROM `amazon_checkouts` WHERE `amazon_checkouts`.`created_at` >= `amazon_basket`.`sent_at`);
