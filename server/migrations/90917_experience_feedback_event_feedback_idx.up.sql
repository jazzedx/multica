-- The detail timeline and feedback deletion read events by feedback.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_experience_feedback_event_feedback
    ON experience_feedback_event (workspace_id, feedback_id, created_at);
