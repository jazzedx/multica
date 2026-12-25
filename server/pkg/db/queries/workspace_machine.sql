-- name: ListWorkspaceMachines :many
SELECT daemon_id, kind, labels, updated_by, updated_at
FROM workspace_machine
WHERE workspace_id = @workspace_id
ORDER BY daemon_id;

-- name: ListMachineRuntimes :many
-- Every runtime a daemon hosts in the workspace, with what decides whether
-- it can be a machine of the workspace (local mode) and who owns it.
SELECT id, owner_id, runtime_mode FROM agent_runtime
WHERE workspace_id = @workspace_id AND daemon_id = @daemon_id::text;

-- name: UpsertWorkspaceMachine :one
-- Pair the write with the workspace teardown lock in the same statement so a
-- concurrent workspace delete cannot leave an orphan row behind. Fields whose
-- set_* flag is false keep their stored value (or the default on insert).
INSERT INTO workspace_machine (workspace_id, daemon_id, kind, labels, updated_by)
SELECT workspace.id, sqlc.arg(daemon_id)::text,
    CASE WHEN sqlc.arg(set_kind)::boolean THEN sqlc.narg(kind)::text END,
    CASE WHEN sqlc.arg(set_labels)::boolean THEN sqlc.arg(labels)::text[] ELSE '{}'::text[] END,
    sqlc.arg(updated_by)::uuid
FROM (SELECT id FROM workspace WHERE id = sqlc.arg(workspace_id)::uuid FOR KEY SHARE) AS workspace
ON CONFLICT (workspace_id, daemon_id) DO UPDATE SET
    kind = CASE WHEN sqlc.arg(set_kind)::boolean THEN EXCLUDED.kind ELSE workspace_machine.kind END,
    labels = CASE WHEN sqlc.arg(set_labels)::boolean THEN EXCLUDED.labels ELSE workspace_machine.labels END,
    updated_by = EXCLUDED.updated_by,
    updated_at = now()
RETURNING daemon_id, kind, labels, updated_by, updated_at;

-- name: DeleteWorkspaceMachines :exec
DELETE FROM workspace_machine WHERE workspace_id = @workspace_id;

-- name: GetWorkspaceMachineKind :one
-- The admin-set kind of one machine; NULL or no row means not set.
SELECT kind FROM workspace_machine
WHERE workspace_id = @workspace_id AND daemon_id = @daemon_id::text;
