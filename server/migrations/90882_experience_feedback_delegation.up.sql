-- Delegated feedback writes (an agent submitting on behalf of a person),
-- create-request idempotency, and feedback attachments.

ALTER TABLE experience_feedback
    ADD COLUMN submitted_by_type TEXT CHECK (submitted_by_type IN ('member', 'agent')),
    ADD COLUMN submitted_by_id   UUID;

-- Existing rows were all written by the reporter in the web app.
UPDATE experience_feedback
SET submitted_by_type = 'member',
    submitted_by_id   = reporter_user_id
WHERE submitted_by_type IS NULL;

CREATE TABLE experience_feedback_idempotency (
    workspace_id    UUID NOT NULL,
    idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
    request_hash    TEXT NOT NULL,
    -- Null while the first request that owns this key is still creating the
    -- feedback row inside its transaction.
    feedback_id     UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, idempotency_key)
);

-- Feedback owns attachments the same way an issue does. Like the other
-- experience_feedback tables (see 90878) there is no FK; deleting a feedback
-- removes its attachment rows in application code.
ALTER TABLE attachment ADD COLUMN feedback_id UUID;
