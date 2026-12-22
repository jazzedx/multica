-- Additional linked issues are matched with additional_issue_ids @> ARRAY[id].
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_experience_feedback_additional_issues
    ON experience_feedback USING gin (additional_issue_ids);
