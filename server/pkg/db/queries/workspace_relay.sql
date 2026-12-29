-- name: CreateWorkspaceRelay :one
-- Pair the insert with the workspace teardown lock in the same statement.
INSERT INTO workspace_relay (id, workspace_id, name, enrollment_hash, enrollment_expires_at)
SELECT sqlc.arg(id)::uuid, workspace.id, sqlc.arg(name)::text, sqlc.arg(enrollment_hash)::text, now() + interval '10 minutes'
FROM (SELECT id FROM workspace WHERE id = sqlc.arg(workspace_id)::uuid FOR KEY SHARE) AS workspace
RETURNING enrollment_expires_at;

-- name: ListWorkspaceRelays :many
SELECT id, name, platform, last_seen_at, paused,
    COALESCE(CASE WHEN runtime_report->>'session' = session_id::text THEN runtime_report->>'runtime' END, '')::text AS runtime,
    CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
         WHEN credential_hash IS NULL THEN 'pending'
         WHEN session_id IS NOT NULL AND last_seen_at > now() - interval '90 seconds' THEN 'online'
         ELSE 'offline' END::text AS status
FROM workspace_relay WHERE workspace_id = sqlc.arg(workspace_id)
    AND (sqlc.narg(relay_id)::uuid IS NULL OR id = sqlc.narg(relay_id)::uuid) ORDER BY name, id;

-- name: EnrollWorkspaceRelay :execrows
UPDATE workspace_relay SET platform = sqlc.arg(platform)::text, credential_hash = sqlc.arg(credential_hash)::text,
    enrollment_hash = NULL, enrollment_expires_at = NULL
WHERE id = sqlc.arg(id) AND enrollment_hash = sqlc.arg(enrollment_hash)::text
    AND enrollment_expires_at > clock_timestamp() AND revoked_at IS NULL;

-- name: AuthenticateWorkspaceRelay :one
SELECT workspace_id FROM workspace_relay WHERE id = $1 AND credential_hash = sqlc.arg(credential_hash)::text AND revoked_at IS NULL;

-- name: ClaimWorkspaceRelaySession :execrows
UPDATE workspace_relay SET session_id = sqlc.arg(session_id)::uuid, last_seen_at = now(),
    runtime_report = CASE WHEN sqlc.arg(runtime)::text <> '' THEN
        jsonb_build_object('session', sqlc.arg(session_id)::uuid, 'runtime', sqlc.arg(runtime)::text) END
WHERE id = $1 AND credential_hash = sqlc.arg(credential_hash)::text AND revoked_at IS NULL;

-- name: TouchWorkspaceRelaySession :execrows
UPDATE workspace_relay SET last_seen_at = now()
WHERE id = $1 AND session_id = sqlc.arg(session_id)::uuid AND revoked_at IS NULL;

-- name: ReleaseWorkspaceRelaySession :exec
UPDATE workspace_relay SET session_id = NULL WHERE id = $1 AND session_id = sqlc.arg(session_id)::uuid;

-- name: ReissueWorkspaceRelayEnrollment :one
-- Issue a fresh one-time code for a station that has not enrolled yet.
UPDATE workspace_relay
SET enrollment_hash = sqlc.arg(enrollment_hash)::text, enrollment_expires_at = now() + interval '10 minutes'
FROM (SELECT id FROM workspace WHERE id = sqlc.arg(workspace_id)::uuid FOR KEY SHARE) AS workspace
WHERE workspace_relay.id = sqlc.arg(id)::uuid AND workspace_relay.workspace_id = workspace.id
    AND workspace_relay.revoked_at IS NULL AND workspace_relay.credential_hash IS NULL
RETURNING workspace_relay.enrollment_expires_at;

-- name: RevokeWorkspaceRelay :execrows
UPDATE workspace_relay SET revoked_at = COALESCE(revoked_at, now()), enrollment_hash = NULL, enrollment_expires_at = NULL,
    credential_hash = NULL, session_id = NULL, paused = false WHERE id = $1 AND workspace_id = $2;

-- name: SetWorkspaceRelayPaused :execrows
UPDATE workspace_relay SET paused = sqlc.arg(paused)::boolean
WHERE id = sqlc.arg(id) AND workspace_id = sqlc.arg(workspace_id)
    AND revoked_at IS NULL AND credential_hash IS NOT NULL;

-- name: GetActiveWorkspaceRelaySession :one
-- Use this workspace-scoped lookup again at dispatch time, including after a reconnect.
-- Only maintenance and already-issued invitations can use a paused station.
SELECT session_id::uuid AS session_id FROM workspace_relay WHERE id = sqlc.arg(id) AND workspace_id = sqlc.arg(workspace_id)
    AND (NOT paused OR sqlc.arg(allow_paused)::boolean) AND revoked_at IS NULL AND credential_hash IS NOT NULL
    AND session_id IS NOT NULL AND last_seen_at > now() - interval '90 seconds';

-- name: LockWorkspaceRelayForBinding :one
SELECT id FROM workspace_relay WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL FOR SHARE;

-- name: LockWorkspaceRelayForRecordDelete :one
SELECT (revoked_at IS NOT NULL)::boolean AS revoked FROM workspace_relay
WHERE id = $1 AND workspace_id = $2 FOR UPDATE;

-- name: CountWorkspaceRelayReferences :one
SELECT
    (SELECT count(*) FROM vcs_connection v WHERE v.workspace_id = sqlc.arg(workspace_id)::uuid AND (v.relay_id = sqlc.arg(relay_id)::uuid OR sqlc.arg(relay_id)::uuid = ANY(v.relay_fallback_ids))) AS git,
    (SELECT count(*) FROM workspace_mcp_server m WHERE m.workspace_id = sqlc.arg(workspace_id)::uuid AND (m.relay_id = sqlc.arg(relay_id)::uuid OR sqlc.arg(relay_id)::uuid = ANY(m.relay_fallback_ids))) AS mcp,
    (SELECT count(*) FROM workspace_server s WHERE s.workspace_id = sqlc.arg(workspace_id)::uuid AND (s.relay_id = sqlc.arg(relay_id)::uuid OR sqlc.arg(relay_id)::uuid = ANY(s.relay_fallback_ids))) AS servers;

-- name: DeleteRevokedWorkspaceRelayRecord :exec
DELETE FROM workspace_relay WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NOT NULL;

-- name: DeleteWorkspaceRelays :exec
DELETE FROM workspace_relay WHERE workspace_id = $1;

-- name: GetWorkspaceRelayPool :one
SELECT workspace_id, primary_relay_id, backup_relay_ids, updated_at
FROM workspace_relay_pool WHERE workspace_id = sqlc.arg(workspace_id)::uuid;

-- name: UpsertWorkspaceRelayPool :one
INSERT INTO workspace_relay_pool (workspace_id, primary_relay_id, backup_relay_ids, updated_at)
VALUES (sqlc.arg(workspace_id)::uuid, sqlc.narg(primary_relay_id)::uuid, sqlc.arg(backup_relay_ids)::uuid[], now())
ON CONFLICT (workspace_id) DO UPDATE SET
    primary_relay_id = EXCLUDED.primary_relay_id,
    backup_relay_ids = EXCLUDED.backup_relay_ids,
    updated_at = now()
RETURNING *;

-- name: ListWorkspaceRelayPoolStations :many
SELECT station.id::text AS id
FROM workspace_relay_pool pool
JOIN workspace_relay station ON station.workspace_id = pool.workspace_id
    AND (station.id = pool.primary_relay_id OR station.id = ANY(pool.backup_relay_ids))
WHERE pool.workspace_id = sqlc.arg(workspace_id)::uuid
    AND NOT station.paused AND station.revoked_at IS NULL AND station.credential_hash IS NOT NULL
    AND station.session_id IS NOT NULL AND station.last_seen_at > now() - interval '90 seconds'
ORDER BY (station.id = pool.primary_relay_id) DESC, array_position(pool.backup_relay_ids, station.id);

-- name: ListEffectiveWorkspaceRelayPoolStations :many
-- Every route resolves its stations from the workspace relay pool. A workspace
-- without a saved pool row is a one-station pool: the station the resource is
-- bound to is its primary and there are no backups. Revoking that bound
-- station invalidates the route even when another pool station is online.
WITH configured AS (
    SELECT primary_relay_id, backup_relay_ids
    FROM workspace_relay_pool
    WHERE workspace_id = sqlc.arg(workspace_id)::uuid
), bound AS (
    SELECT 1
    FROM workspace_relay
    WHERE workspace_id = sqlc.arg(workspace_id)::uuid
        AND id = sqlc.arg(bound_relay_id)::uuid
        AND revoked_at IS NULL AND credential_hash IS NOT NULL
), effective AS (
    SELECT
        COALESCE((SELECT primary_relay_id FROM configured), sqlc.arg(bound_relay_id)::uuid) AS primary_relay_id,
        (SELECT backup_relay_ids FROM configured) AS backup_relay_ids
)
SELECT station.id::text AS id
FROM effective
JOIN workspace_relay station ON station.workspace_id = sqlc.arg(workspace_id)::uuid
    AND EXISTS (SELECT 1 FROM bound)
    AND (station.id = effective.primary_relay_id OR station.id = ANY(effective.backup_relay_ids))
WHERE NOT station.paused AND station.revoked_at IS NULL AND station.credential_hash IS NOT NULL
    AND station.session_id IS NOT NULL AND station.last_seen_at > now() - interval '90 seconds'
ORDER BY (station.id = effective.primary_relay_id) DESC, array_position(effective.backup_relay_ids, station.id);

-- name: DeleteWorkspaceRelayPool :exec
DELETE FROM workspace_relay_pool WHERE workspace_id = $1;
