CREATE TABLE edit_candidates (
    id TEXT PRIMARY KEY NOT NULL,
    base_revision INTEGER NOT NULL REFERENCES scene_revisions(revision),
    selected_id TEXT,
    actor TEXT NOT NULL,
    request TEXT NOT NULL CHECK (json_valid(request)),
    status TEXT NOT NULL CHECK (status IN ('running', 'ready', 'invalid', 'failed', 'cancelled', 'discarded', 'adopted')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    label TEXT,
    error TEXT,
    adopted_revision INTEGER REFERENCES scene_revisions(revision),
    hash TEXT,
    payload TEXT CHECK (payload IS NULL OR json_valid(payload)),
    glb BLOB,
    png BLOB
);
CREATE INDEX edit_candidates_by_time ON edit_candidates(created_at DESC, id DESC);
CREATE TABLE candidate_events (
    seq INTEGER PRIMARY KEY,
    candidate_id TEXT NOT NULL REFERENCES edit_candidates(id)
);
