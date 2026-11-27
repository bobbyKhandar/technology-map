CREATE TABLE `graph_topics` (
	`owner_id` text NOT NULL,
	`id` text NOT NULL,
	`parent_id` text,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`resources` text DEFAULT '[]' NOT NULL,
	`position` integer DEFAULT 100 NOT NULL,
	PRIMARY KEY(`owner_id`, `id`),
	FOREIGN KEY (`owner_id`,`parent_id`) REFERENCES `graph_topics`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `graph_topics_parent` ON `graph_topics` (`owner_id`,`parent_id`,`position`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `graph_topics_owner_id_parent_id_normalized_name_unique` ON `graph_topics` (`owner_id`,`parent_id`,`normalized_name`);--> statement-breakpoint
CREATE TABLE `graph_dependencies` (
	`owner_id` text NOT NULL,
	`source_id` text NOT NULL,
	`target_id` text NOT NULL,
	PRIMARY KEY(`owner_id`, `source_id`, `target_id`),
	FOREIGN KEY (`owner_id`,`source_id`) REFERENCES `graph_topics`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`target_id`) REFERENCES `graph_topics`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "graph_dependencies_no_self_link" CHECK("graph_dependencies"."source_id" <> "graph_dependencies"."target_id")
);
--> statement-breakpoint
CREATE INDEX `graph_dependencies_target` ON `graph_dependencies` (`owner_id`,`target_id`);--> statement-breakpoint
CREATE TABLE `graph_seed` (
	`owner_id` text PRIMARY KEY NOT NULL
);
