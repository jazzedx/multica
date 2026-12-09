CREATE TABLE user_code_host_token (
    user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    instance_url text NOT NULL,
    provider text NOT NULL,
    login text NOT NULL DEFAULT '',
    sealed_token bytea NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, instance_url)
);

-- Every provider may route through a relay, and personal identity no longer
-- needs one: members bind their own token for direct connections too.
ALTER TABLE vcs_connection DROP CONSTRAINT vcs_connection_check;
ALTER TABLE vcs_connection ADD CONSTRAINT vcs_connection_check CHECK (auth_mode IN ('fixed', 'personal'));
