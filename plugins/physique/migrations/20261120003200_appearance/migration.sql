CREATE TABLE `physique_appearance` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`week` text NOT NULL,
	`attempt` integer NOT NULL,
	`due_at` text,
	`asked_at` text,
	`answered_at` text,
	`state` text NOT NULL,
	`photo` text,
	`scores` text,
	`notes` text,
	`do_next` text,
	`previous` text,
	`judged_at` text,
	`model` text
);
