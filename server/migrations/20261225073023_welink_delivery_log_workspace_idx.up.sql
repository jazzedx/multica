-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_welink_delivery_log_workspace_created
    ON welink_delivery_log (workspace_id, created_at DESC);
