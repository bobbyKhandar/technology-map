CREATE TABLE graph_topics (
  owner_id TEXT NOT NULL,
  id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  resources TEXT NOT NULL DEFAULT '[]',
  position INTEGER NOT NULL DEFAULT 100,
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, parent_id, normalized_name),
  FOREIGN KEY (owner_id, parent_id) REFERENCES graph_topics (owner_id, id)
);
--> statement-breakpoint
CREATE INDEX graph_topics_parent ON graph_topics (owner_id, parent_id, position, name);
--> statement-breakpoint
CREATE TABLE graph_dependencies (
  owner_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  PRIMARY KEY (owner_id, source_id, target_id),
  FOREIGN KEY (owner_id, source_id) REFERENCES graph_topics (owner_id, id),
  FOREIGN KEY (owner_id, target_id) REFERENCES graph_topics (owner_id, id),
  CHECK (source_id <> target_id)
);
--> statement-breakpoint
CREATE INDEX graph_dependencies_target ON graph_dependencies (owner_id, target_id);
--> statement-breakpoint
CREATE TABLE graph_seed (
  owner_id TEXT PRIMARY KEY NOT NULL
);
