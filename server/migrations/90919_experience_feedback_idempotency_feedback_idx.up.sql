-- Feedback deletion clears its idempotency keys by feedback.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_experience_feedback_idempotency_feedback
    ON experience_feedback_idempotency (feedback_id) WHERE feedback_id IS NOT NULL;
