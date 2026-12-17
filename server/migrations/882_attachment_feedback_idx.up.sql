CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_attachment_feedback
    ON attachment (feedback_id) WHERE feedback_id IS NOT NULL;
