-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- Images posted in an experience feedback comment (VTX-549). Bound to both the
-- comment and its feedback: the comment owns the image, and the feedback
-- binding keeps hub read access and feedback deletion cleanup working without
-- changing any existing attachment query.
ALTER TABLE attachment ADD COLUMN IF NOT EXISTS feedback_comment_id UUID;
