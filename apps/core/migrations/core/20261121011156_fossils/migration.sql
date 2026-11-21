DROP TABLE `layout_locks`;--> statement-breakpoint
DROP TABLE `layout_positions`;--> statement-breakpoint
-- What only the widget windows read (ADR-0039), and the plugin modes M8 removed.
DELETE FROM `settings` WHERE `owner` = 'layout' AND `key` IN ('dock', 'sizes', 'order', 'compact', 'scene.mode');--> statement-breakpoint
DELETE FROM `settings` WHERE `key` = 'mode' AND `owner` IN ('gratitude', 'hue', 'meal', 'physique', 'ring', 'usage', 'weight', 'whoop');--> statement-breakpoint
-- Scheduler rows of jobs no portal or core defines any more: v0.1's one-time imports, the forward
-- bridge's legacy actions (M8) and the retired usage portal.
DELETE FROM `jobs` WHERE `name` IN ('core.legacyActions', 'gratitude.import', 'meal.import', 'physique.import', 'ring.import', 'usage.refresh', 'weight.import', 'whoop.import');
