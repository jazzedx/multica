CREATE TABLE password_handle (
    handle text NOT NULL CHECK (handle ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
    user_id uuid,
    temporary_digest bytea,
    expires_at timestamptz,
    CHECK ((user_id IS NULL AND temporary_digest IS NOT NULL AND expires_at IS NOT NULL)
        OR (user_id IS NOT NULL AND temporary_digest IS NULL AND expires_at IS NULL))
);
