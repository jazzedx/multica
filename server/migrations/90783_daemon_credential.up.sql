CREATE TABLE daemon_credential (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL,
    daemon_id text NOT NULL,
    profile text NOT NULL DEFAULT '',
    token_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
