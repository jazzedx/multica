-- Serves the workspace teardown sweep of task_phase_usage.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_phase_usage_workspace
    ON task_phase_usage (workspace_id);
