ALTER TABLE `todo_tasks` ADD `day` text;--> statement-breakpoint
CREATE INDEX `todo_tasks_day` ON `todo_tasks` (`day`);--> statement-breakpoint
-- Every open task is on a day or in the Backlog (ADR-0055, point 6), from the row's own values
-- and no clock, so it runs the same on every home. A stuck task goes to the Backlog; one resting
-- until a day (not_before) is planned for that day; every other open task gets the day before it
-- was created, so it shows on today as carried once and the owner settles the old list in one
-- step. Done and dropped tasks and every block are untouched. The next migration drops the old
-- columns.
UPDATE `todo_tasks` SET `day` = CASE WHEN `stuck` <> 0 THEN NULL WHEN `not_before` IS NOT NULL THEN `not_before` ELSE date(`created_at`, '-1 day') END WHERE `status` = 'open';
