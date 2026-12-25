-- One committed result per human operation. No source instructions or secrets.
CREATE TABLE IF NOT EXISTS workflow_reuse (
    workspace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    request_id uuid NOT NULL,
    request_hash bytea NOT NULL,
    result jsonb NOT NULL,
    PRIMARY KEY (workspace_id, user_id, request_id)
);
