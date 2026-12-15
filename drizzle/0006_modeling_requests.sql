CREATE TABLE modeling_requests (
  id TEXT PRIMARY KEY,
  input TEXT NOT NULL,
  brief TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  last_id TEXT
);
ALTER TABLE edit_candidates ADD COLUMN request_hash TEXT;
ALTER TABLE edit_candidates ADD COLUMN attempt INTEGER;
ALTER TABLE edit_candidates ADD COLUMN question TEXT;
