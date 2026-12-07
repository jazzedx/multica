-- Serves issue deletion's sweep of task_phase_timing.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_task_phase_timing_issue
    ON task_phase_timing (issue_id) WHERE issue_id IS NOT NULL;
