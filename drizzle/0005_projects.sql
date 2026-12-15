-- Revision numbers stay unique across projects, so old URLs remain valid.
CREATE TABLE projects (
 id INTEGER PRIMARY KEY,
 title TEXT NOT NULL,
 latest INTEGER NOT NULL,
 version INTEGER NOT NULL,
 deleted INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE scene_revisions ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE scene_revisions ADD COLUMN project_title TEXT NOT NULL DEFAULT '作品 1';
CREATE INDEX revisions_by_project ON scene_revisions(project_id, revision DESC);
INSERT INTO projects(id,title,latest,version,updated_at)
 SELECT 1, project_title, revision, 1, created_at FROM scene_revisions ORDER BY revision DESC LIMIT 1;
CREATE TABLE project_requests (
 id TEXT PRIMARY KEY,
 request TEXT NOT NULL,
 result TEXT NOT NULL
);
