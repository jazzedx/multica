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

-- name: ListDaemonCredentialsByUser :many
-- device_name is the host the daemon last registered a runtime from.
SELECT dc.id, dc.daemon_id, dc.profile, dc.created_at, dc.last_used_at,
    COALESCE((
        SELECT split_part(r.device_info, ' · ', 1)
        FROM agent_runtime r
        WHERE r.daemon_id = dc.daemon_id AND r.owner_id = dc.user_id AND r.device_info <> ''
        ORDER BY r.last_seen_at DESC NULLS LAST
        LIMIT 1
    ), '')::text AS device_name
FROM daemon_credential dc
WHERE dc.user_id = $1
ORDER BY dc.created_at DESC;

-- name: RevokeDaemonCredential :one
DELETE FROM daemon_credential
WHERE id = $1 AND user_id = $2
RETURNING token_hash;

-- name: UpdateDaemonCredentialLastUsed :exec
UPDATE daemon_credential
SET last_used_at = now()
WHERE id = $1;
