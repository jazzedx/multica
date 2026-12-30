-- Reverts 20261230120200_experience_feedback_comment_allow_empty.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE experience_feedback_comment
    DROP CONSTRAINT IF EXISTS experience_feedback_comment_content_check;
ALTER TABLE experience_feedback_comment
    ADD CONSTRAINT experience_feedback_comment_content_check
    CHECK (char_length(content) BETWEEN 1 AND 20000);
