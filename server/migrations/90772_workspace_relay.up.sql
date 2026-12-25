CREATE TABLE workspace_relay (
    id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 128),
    platform text CHECK (platform IN ('windows', 'linux')),
    enrollment_hash text,
    enrollment_expires_at timestamptz,
    credential_hash text,
    session_id uuid,
    last_seen_at timestamptz,
    revoked_at timestamptz,
    CHECK ((enrollment_hash IS NULL) = (enrollment_expires_at IS NULL)),
    CHECK (revoked_at IS NULL OR (enrollment_hash IS NULL AND credential_hash IS NULL AND session_id IS NULL))
);

-- NOTIFY is delivered only on commit. Include the previous session ID so a
-- delayed close can never interrupt a later reconnect on the same relay.
CREATE FUNCTION notify_workspace_relay_session_end() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' OR NEW.revoked_at IS NOT NULL THEN
        PERFORM pg_notify('workspace_relay_session_end', OLD.session_id::text || ':revoked');
    ELSIF NEW.session_id IS DISTINCT FROM OLD.session_id THEN
        PERFORM pg_notify('workspace_relay_session_end', OLD.session_id::text || ':replaced');
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER workspace_relay_session_end AFTER UPDATE OF session_id OR DELETE ON workspace_relay
    FOR EACH ROW WHEN (OLD.session_id IS NOT NULL) EXECUTE FUNCTION notify_workspace_relay_session_end();
