CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS workspace_machine_key ON workspace_machine (workspace_id, daemon_id);
