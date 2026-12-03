-- Places and items leave Presence for good (#1409): the arrivals at and departures from named
-- places go first, by hand, before their place_id column is dropped. Home and away stay.
DELETE FROM `presence_changes` WHERE `kind` IN ('atPlace', 'leftPlace');--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `apple_since` text;--> statement-breakpoint
ALTER TABLE `presence_settings` ADD `apple_ended_at` text;--> statement-breakpoint
DROP INDEX IF EXISTS `presence_item_changes_at`;--> statement-breakpoint
DROP INDEX IF EXISTS `presence_item_changes_item`;--> statement-breakpoint
DROP INDEX IF EXISTS `presence_item_reports_reported_at`;--> statement-breakpoint
DROP TABLE `presence_fixes`;--> statement-breakpoint
DROP TABLE `presence_item_changes`;--> statement-breakpoint
DROP TABLE `presence_item_reports`;--> statement-breakpoint
DROP TABLE `presence_items`;--> statement-breakpoint
DROP TABLE `presence_places`;--> statement-breakpoint
ALTER TABLE `presence_settings` DROP COLUMN `find_my_minutes`;--> statement-breakpoint
ALTER TABLE `presence_settings` DROP COLUMN `items_minutes`;--> statement-breakpoint
ALTER TABLE `presence_settings` DROP COLUMN `phone_device_id`;--> statement-breakpoint
ALTER TABLE `presence_settings` DROP COLUMN `phone_pulled_at`;--> statement-breakpoint
ALTER TABLE `presence_settings` DROP COLUMN `items_asked_at`;--> statement-breakpoint
ALTER TABLE `presence_settings` DROP COLUMN `apple_items_reauth`;--> statement-breakpoint
ALTER TABLE `presence_changes` DROP COLUMN `place_id`;