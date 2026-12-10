CREATE TABLE daemon_credential (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    daemon_id text NOT NULL,
    profile text NOT NULL DEFAULT '',
    token_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_daemon_credential_hash ON daemon_credential (token_hash);
CREATE UNIQUE INDEX idx_daemon_credential_user_daemon ON daemon_credential (user_id, daemon_id, profile);
