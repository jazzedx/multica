CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_experience_feedback_workspace_source
    ON experience_feedback (workspace_id, source_workspace_id, status);
