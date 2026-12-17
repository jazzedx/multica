ALTER TABLE attachment DROP COLUMN IF EXISTS feedback_id;

DROP TABLE IF EXISTS experience_feedback_idempotency;

ALTER TABLE experience_feedback
    DROP COLUMN IF EXISTS submitted_by_id,
    DROP COLUMN IF EXISTS submitted_by_type;
