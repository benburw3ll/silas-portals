CREATE TABLE `secrets` (
	`name` text PRIMARY KEY,
	`nonce` blob NOT NULL,
	`ciphertext` blob NOT NULL,
	`updated_at` text NOT NULL
);
