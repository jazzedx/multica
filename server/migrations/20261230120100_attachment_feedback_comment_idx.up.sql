-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_attachment_feedback_comment
    ON attachment (feedback_comment_id) WHERE feedback_comment_id IS NOT NULL;
