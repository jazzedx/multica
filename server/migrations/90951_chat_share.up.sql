-- Keep references only. A changed or missing message invalidates the excerpt.
CREATE TABLE IF NOT EXISTS chat_share (
    workspace_id UUID NOT NULL,
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    chat_session_id UUID NOT NULL,
    creator_id UUID NOT NULL,
    member_id UUID NOT NULL,
    agent_id UUID NOT NULL,
    project_id UUID,
    message_ids UUID[] NOT NULL CHECK (cardinality(message_ids) BETWEEN 1 AND 100),
    fingerprint TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (workspace_id, id)
);
