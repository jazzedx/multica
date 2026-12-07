-- Serves issue deletion's sweep of task_phase_usage.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_phase_usage_issue
    ON task_phase_usage (issue_id) WHERE issue_id IS NOT NULL;
