-- The comment thread and feedback deletion read comments by feedback.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_experience_feedback_comment_feedback
    ON experience_feedback_comment (workspace_id, feedback_id, created_at);
