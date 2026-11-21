ALTER TABLE `nudges` ADD `locked_at` text;--> statement-breakpoint
-- A run open when this lands keeps the time its lock held, from its tracked outcome (#685).
UPDATE `nudges` SET `locked_at` = (SELECT `o`.`locked_at` FROM `nudge_outcomes` `o` WHERE `o`.`run` = `nudges`.`id`) WHERE `state` = 'open';
