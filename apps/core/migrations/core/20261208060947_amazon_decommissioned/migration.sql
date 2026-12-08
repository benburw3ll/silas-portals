-- The Amazon portal is decommissioned (ADR-0091). Its own tables, its switch, its master values
-- and its secrets stay; only core's rows that would still act are changed, as ADR-0074 did.
-- Its jobs' scheduler rows.
DELETE FROM `jobs` WHERE `name` IN ('amazon.readOrders', 'amazon.readPrices');--> statement-breakpoint
-- A kept body of its would hold one of the six places, with no way to let it go in the hub.
UPDATE `settings` SET `value` = json_set(`value`, '$.ids', json((SELECT json_group_array(j.`value` ORDER BY j.`key`) FROM json_each(`settings`.`value`, '$.ids') AS j WHERE j.`value` <> 'amazon'))) WHERE `owner` = 'layout' AND `key` = 'scene.kept' AND json_valid(`value`) AND json_type(`value`, '$.ids') = 'array';--> statement-breakpoint
-- The same for a tile at a glance, and a kept body's saved place.
UPDATE `settings` SET `value` = json((SELECT json_group_array(CASE WHEN j.`type` IN ('object', 'array') THEN json(j.`value`) ELSE j.`value` END ORDER BY j.`key`) FROM json_each(`settings`.`value`) AS j WHERE j.`type` <> 'object' OR coalesce(json_extract(j.`value`, '$.portal'), '') <> 'amazon')) WHERE `owner` = 'layout' AND `key` = 'scene.slots' AND json_valid(`value`) AND json_type(`value`) = 'array';--> statement-breakpoint
UPDATE `settings` SET `value` = json_remove(`value`, '$.amazon') WHERE `owner` = 'layout' AND `key` = 'scene.keptPlaces' AND json_valid(`value`) AND json_type(`value`) = 'object';
