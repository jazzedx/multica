-- Workspace service accounts: the account daemons on self-hosted cloud
-- machines sign in as. One per workspace while the setting is on.

-- name: GetWorkspaceServiceAccount :one
SELECT sa.workspace_id, sa.user_id, sa.created_by, sa.created_at,
       u.name AS user_name, u.email AS user_email
FROM workspace_service_account sa
JOIN "user" u ON u.id = sa.user_id
WHERE sa.workspace_id = @workspace_id;

-- name: LockWorkspaceServiceAccount :one
-- Holds the setting while a bootstrap token is issued, so turning the
-- setting off either waits for the token and deletes it, or lands first and
-- no token is issued.
SELECT workspace_id, user_id FROM workspace_service_account
WHERE workspace_id = @workspace_id
FOR SHARE;

-- name: InsertWorkspaceServiceAccount :one
-- Pairs the row with the workspace teardown lock. A concurrent enable waits
-- on the primary key and then inserts nothing.
INSERT INTO workspace_service_account (workspace_id, user_id, created_by)
SELECT workspace.id, sqlc.arg(user_id)::uuid, sqlc.narg(created_by)::uuid
FROM (
    SELECT id FROM workspace
    WHERE id = sqlc.arg(workspace_id)::uuid AND deletion_pending_at IS NULL
    FOR KEY SHARE
) AS workspace
ON CONFLICT (workspace_id) DO NOTHING
RETURNING *;

-- name: CreateServiceAccountUser :one
-- A service account never signs in interactively: no password row is
-- written, and it counts as onboarded from the start.
INSERT INTO "user" (id, name, email, kind, onboarded_at)
VALUES (@id, @name, @email, 'service', now())
RETURNING *;

-- name: DeleteWorkspaceServiceAccount :one
DELETE FROM workspace_service_account
WHERE workspace_id = @workspace_id
RETURNING user_id;

-- name: GetWorkspaceServiceAccountUserID :one
SELECT user_id FROM workspace_service_account
WHERE workspace_id = @workspace_id;

-- name: IsServiceAccountUser :one
SELECT EXISTS (SELECT 1 FROM "user" WHERE id = @user_id AND kind = 'service');

-- name: ListHumanMembers :many
-- Workspace members who are people, for fan-out such as @all.
SELECT m.* FROM member m
JOIN "user" u ON u.id = m.user_id
WHERE m.workspace_id = @workspace_id AND u.kind = 'human'
ORDER BY m.created_at ASC;

-- name: GetServiceAccountImpact :one
-- What turning the setting off takes down: the account's runtimes in the
-- workspace, the active agents bound to them, and its daemon credentials.
-- Runtimes that run on a member's own credential go back to that member
-- instead (ReturnServiceAccountRuntimesToTransportOwners) and are counted
-- apart.
SELECT
    (SELECT count(*) FROM agent_runtime r
      WHERE r.workspace_id = @workspace_id AND r.owner_id = @user_id
        AND NOT (r.transport_owner_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM member m
            WHERE m.workspace_id = r.workspace_id AND m.user_id = r.transport_owner_id
        )))::bigint AS runtimes,
    (SELECT count(*) FROM agent a
      JOIN agent_runtime r ON r.id = a.runtime_id
      WHERE r.workspace_id = @workspace_id AND r.owner_id = @user_id
        AND a.archived_at IS NULL
        AND NOT (r.transport_owner_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM member m
            WHERE m.workspace_id = r.workspace_id AND m.user_id = r.transport_owner_id
        )))::bigint AS agents,
    (SELECT count(*) FROM daemon_credential dc
      WHERE dc.user_id = @user_id)::bigint AS daemon_credentials,
    (SELECT count(*) FROM agent_runtime r
      WHERE r.workspace_id = @workspace_id AND r.owner_id = @user_id
        AND r.transport_owner_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM member m
            WHERE m.workspace_id = r.workspace_id AND m.user_id = r.transport_owner_id
        ))::bigint AS returned_runtimes;

-- name: DeleteDaemonCredentialsByUser :many
DELETE FROM daemon_credential
WHERE user_id = @user_id
RETURNING token_hash;

-- name: DeleteWorkspaceServiceAccounts :many
-- Workspace teardown: the row goes with the workspace, and the caller retires
-- the account it names.
DELETE FROM workspace_service_account
WHERE workspace_id = @workspace_id
RETURNING user_id;

-- name: AdoptRetiredServiceAccountRuntimes :many
-- A machine reconnecting after the setting was turned off and on again keeps
-- its daemon_id, but its runtimes still name the retired account. The
-- workspace's current service account takes them over so registration passes
-- the ownership fence. Only rows of a tombstoned service account move.
UPDATE agent_runtime r
SET owner_id = @owner_id, updated_at = now()
WHERE r.workspace_id = @workspace_id
  AND r.daemon_id = @daemon_id
  AND EXISTS (
      SELECT 1 FROM workspace_service_account sa
      WHERE sa.workspace_id = @workspace_id AND sa.user_id = @owner_id
  )
  AND r.owner_id IN (
      SELECT u.id FROM "user" u
      WHERE u.kind = 'service' AND u.deleted_at IS NOT NULL
  )
RETURNING r.id;
