ALTER TABLE `deals_hunts` ADD `coupons_searched` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `deals_hunts` ADD `pages_checked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `deals_offers` ADD `checked_at` text;--> statement-breakpoint
-- A deep hunt that ran before #1167 searched coupons; a quick one did not, and none opened a page.
UPDATE `deals_hunts` SET `coupons_searched` = 1 WHERE `depth` = 'deep' AND `status` = 'done';
