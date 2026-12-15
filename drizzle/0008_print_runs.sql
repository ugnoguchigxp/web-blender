CREATE TABLE print_runs (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL REFERENCES scene_revisions(revision),
  signature TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running','completed','cancelled','failed')),
  report TEXT CHECK(report IS NULL OR json_valid(report)),
  hash TEXT,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX print_runs_by_revision ON print_runs(revision, created_at DESC);
CREATE TABLE print_selections (
  run_id TEXT NOT NULL REFERENCES print_runs(id),
  layout_id TEXT NOT NULL,
  result TEXT NOT NULL CHECK(json_valid(result)),
  PRIMARY KEY(run_id,layout_id)
);
CREATE TABLE print_artifacts (
  hash TEXT PRIMARY KEY,
  bytes BLOB NOT NULL
);
