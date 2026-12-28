-- Fork migration. Guard objects that may already exist or be gone.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_issue_relation_target
    ON issue_relation (target_issue_id);
