CREATE TABLE scene_revisions (
    revision INTEGER PRIMARY KEY CHECK (revision > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    actor TEXT NOT NULL,
    label TEXT NOT NULL,
    engine TEXT NOT NULL,
    source_hash TEXT NOT NULL,
    source TEXT NOT NULL,
    report TEXT NOT NULL CHECK (json_valid(report)),
    glb BLOB NOT NULL,
    png BLOB NOT NULL
);
