CREATE TABLE `amazon_fills` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`state` text NOT NULL,
	`via` text NOT NULL,
	`lines` text NOT NULL,
	`settled` text DEFAULT '[]' NOT NULL,
	`ended` text,
	`started_at` text NOT NULL,
	`day` text NOT NULL,
	`ended_at` text
);
--> statement-breakpoint
-- #1331: `sent` meant "links handed over" until now. A line stays sent only when a checkout act
-- was made at or after it was sent (that act could have reached a cart); every other one only had
-- its links handed over, so it is `linked` and the next confirm takes it again.
UPDATE `amazon_basket` SET `state` = 'linked' WHERE `state` = 'sent' AND NOT EXISTS (SELECT 1 FROM `amazon_checkouts` WHERE `amazon_checkouts`.`created_at` >= `amazon_basket`.`sent_at`);
