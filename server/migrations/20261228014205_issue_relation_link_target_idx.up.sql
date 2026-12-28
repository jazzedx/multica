-- Fork migration. Guard objects that may already exist or be gone.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_issue_relation_link_target
    ON issue_relation_link (target_issue_id);
