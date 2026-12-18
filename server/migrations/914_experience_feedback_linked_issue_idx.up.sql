-- Issue updates and deletes find the feedback linked to that issue
-- (feedback_on_issue_change); without this they scan the hub's feedback.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_experience_feedback_linked_issue
    ON experience_feedback (workspace_id, linked_issue_id) WHERE linked_issue_id IS NOT NULL;
