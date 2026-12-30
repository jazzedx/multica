-- Reverts 20261230120000_experience_feedback_comment_attachment.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE attachment DROP COLUMN IF EXISTS feedback_comment_id;
