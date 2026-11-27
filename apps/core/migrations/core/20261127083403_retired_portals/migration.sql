-- The PC activity and Gratitude portals are retired (ADR-0074). Their own tables, their switches
-- and their master values stay; only core's rows that would still act are changed.
-- Their jobs' scheduler rows.
DELETE FROM `jobs` WHERE `name` IN ('activity.prune', 'gratitude.export', 'gratitude.prompts');--> statement-breakpoint
-- A kept body of theirs would hold one of the six places, with no way to let it go in the hub.
UPDATE `settings` SET `value` = json_set(`value`, '$.ids', json((SELECT json_group_array(j.`value` ORDER BY j.`key`) FROM json_each(`settings`.`value`, '$.ids') AS j WHERE j.`value` NOT IN ('activity', 'gratitude')))) WHERE `owner` = 'layout' AND `key` = 'scene.kept' AND json_valid(`value`) AND json_type(`value`, '$.ids') = 'array';--> statement-breakpoint
-- The same for a tile at a glance, and a kept body's saved place.
UPDATE `settings` SET `value` = json((SELECT json_group_array(CASE WHEN j.`type` IN ('object', 'array') THEN json(j.`value`) ELSE j.`value` END ORDER BY j.`key`) FROM json_each(`settings`.`value`) AS j WHERE j.`type` <> 'object' OR coalesce(json_extract(j.`value`, '$.portal'), '') NOT IN ('activity', 'gratitude'))) WHERE `owner` = 'layout' AND `key` = 'scene.slots' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
UPDATE `settings` SET `value` = json_remove(`value`, '$.activity', '$.gratitude') WHERE `owner` = 'layout' AND `key` = 'scene.keptPlaces' AND json_valid(`value`) AND json_type(`value`) = 'object';--> statement-breakpoint
-- A bulb on the gratitude entry's rule: the rule can no longer be seen or deleted, and core would
-- refuse that bulb to every other rule. The rule's time and switches stay.
UPDATE `settings` SET `value` = json_set(`value`, '$.nudges."gratitude.entry".lock.lights', json('[]')) WHERE `owner` = 'masters' AND `key` = 'gratitude' AND json_valid(`value`) AND json_type(`value`, '$.nudges."gratitude.entry".lock.lights') IS NOT NULL;
