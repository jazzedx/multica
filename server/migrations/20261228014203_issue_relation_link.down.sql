-- Reverts 20261228014203_issue_relation_link.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

DROP TABLE IF EXISTS issue_relation_link;
