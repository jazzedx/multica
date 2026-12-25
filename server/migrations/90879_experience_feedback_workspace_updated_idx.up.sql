CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_experience_feedback_workspace_updated
    ON experience_feedback (workspace_id, updated_at DESC);