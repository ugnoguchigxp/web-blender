CREATE TABLE modeling_activity (
  seq INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  base_revision INTEGER NOT NULL REFERENCES scene_revisions(revision),
  run TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  event TEXT NOT NULL CHECK (json_valid(event))
);
CREATE INDEX modeling_activity_project ON modeling_activity(project_id, seq DESC);
CREATE INDEX modeling_activity_run ON modeling_activity(run, seq DESC);
