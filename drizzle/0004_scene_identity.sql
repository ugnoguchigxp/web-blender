CREATE TABLE scene_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    scene_id TEXT NOT NULL CHECK (length(scene_id) = 32)
);
INSERT INTO scene_identity VALUES (1, lower(hex(randomblob(16))));
