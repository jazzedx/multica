-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- An image-only feedback comment (VTX-549) has no text. The handler still
-- requires either text or an image; the table only bounds the upper length.
ALTER TABLE experience_feedback_comment
    DROP CONSTRAINT IF EXISTS experience_feedback_comment_content_check;
ALTER TABLE experience_feedback_comment
    ADD CONSTRAINT experience_feedback_comment_content_check
    CHECK (char_length(content) <= 20000);
