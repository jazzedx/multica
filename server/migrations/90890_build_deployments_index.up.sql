CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_build_deployments_workspace_version
    ON build_deployments (workspace_id, year_offset, month, seq);
