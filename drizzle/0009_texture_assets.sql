CREATE TABLE texture_assets (
  hash TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('png', 'uv')),
  bytes BLOB NOT NULL
);
