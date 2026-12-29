-- Reverts 20261229021954_repository_activity_snapshots_workspace_idx.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

DROP INDEX CONCURRENTLY IF EXISTS repository_activity_snapshots_workspace_idx;
