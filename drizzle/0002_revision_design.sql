ALTER TABLE scene_revisions ADD COLUMN design TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(design));

-- Keep IDs for consecutive appearances of a name in existing revisions.
-- A deleted and subsequently recreated name starts a new identity.
WITH observations AS (
    SELECT revision, part.key AS name,
        CASE WHEN lag(revision) OVER (PARTITION BY part.key ORDER BY revision) = revision - 1
            THEN 0 ELSE revision END AS introduced
    FROM scene_revisions, json_each(report, '$.parts') AS part
), identities AS (
    SELECT revision, name,
        max(introduced) OVER (PARTITION BY name ORDER BY revision) AS first_revision
    FROM observations
), revisions_with_ids AS (
    SELECT revision, json_group_object(name, 'part-' || first_revision || '-' || name) AS ids
    FROM identities
    GROUP BY revision
)
UPDATE scene_revisions
SET design = json_object(
    'partIds', json(coalesce((SELECT ids FROM revisions_with_ids WHERE revision = scene_revisions.revision), '{}')),
    'constraints', json('[]'),
    'pivots', json('{}'),
    'differences', json('[]')
);
