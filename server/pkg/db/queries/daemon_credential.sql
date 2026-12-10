-- name: IssueDaemonCredential :one
-- One credential per (user, daemon, profile): issuing again replaces the
-- previous hash. previous_hash is returned so the caller can drop it from the
-- cache.
WITH previous AS (
    SELECT dc.token_hash FROM daemon_credential dc
    WHERE dc.user_id = @user_id AND dc.daemon_id = @daemon_id AND dc.profile = @profile
), issued AS (
    INSERT INTO daemon_credential (user_id, daemon_id, profile, token_hash)
    VALUES (@user_id, @daemon_id, @profile, @token_hash)
    ON CONFLICT (user_id, daemon_id, profile) DO UPDATE
        SET token_hash = EXCLUDED.token_hash, created_at = now()
    RETURNING daemon_credential.id
)
SELECT issued.id, COALESCE((SELECT previous.token_hash FROM previous), '')::text AS previous_hash
FROM issued;

-- name: GetDaemonCredentialByHash :one
SELECT * FROM daemon_credential
WHERE token_hash = $1;
