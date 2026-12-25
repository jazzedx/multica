CREATE TABLE user_password (
    user_id uuid NOT NULL,
    session_version uuid NOT NULL DEFAULT gen_random_uuid(),
    password_verifier bytea,
    activation_digest bytea,
    activation_expires_at timestamptz,
    CHECK ((password_verifier IS NOT NULL AND activation_digest IS NULL AND activation_expires_at IS NULL)
        OR (password_verifier IS NULL AND activation_digest IS NOT NULL AND activation_expires_at IS NOT NULL))
);
