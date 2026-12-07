-- Serves the workspace teardown sweep of task_phase_timing.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_phase_timing_workspace
    ON task_phase_timing (workspace_id);
