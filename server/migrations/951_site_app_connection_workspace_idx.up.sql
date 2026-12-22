CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_site_app_connection_workspace
    ON site_app_connection (workspace_id);
