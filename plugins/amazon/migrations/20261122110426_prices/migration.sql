CREATE TABLE `amazon_prices` (
	`asin` text NOT NULL,
	`day` text NOT NULL,
	`price_minor` integer,
	`currency` text,
	`in_stock` integer NOT NULL,
	`seen_at` text NOT NULL,
	CONSTRAINT `amazon_prices_pk` PRIMARY KEY(`asin`, `day`)
);
