CREATE TABLE `layout_locks` (
	`widget` text PRIMARY KEY,
	`locked` integer NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `layout_positions` (
	`setup` text NOT NULL,
	`widget` text NOT NULL,
	`monitor` text NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `layout_positions_pk` PRIMARY KEY(`setup`, `widget`)
);
