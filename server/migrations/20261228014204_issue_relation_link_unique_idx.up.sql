-- Fork migration. Guard objects that may already exist or be gone.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_issue_relation_link_unique
    ON issue_relation_link (issue_id, target_issue_id, relation_type);
