-- name: CreateSquad :one
-- Takes the workspace write fence (see LockWorkspaceForDelete), then FOR KEY
-- SHARE on the leader agent, the lock leader_id's foreign key used to take
-- (MUL-11575): an agent delete holds it FOR UPDATE and refuses while a squad
-- names it (CountSquadsLedByAgents), so the two cannot both commit.
INSERT INTO squad (workspace_id, name, description, leader_id, creator_id, avatar_url)
SELECT $1, $2, $3, $4, $5, $6
WHERE EXISTS (SELECT 1 FROM workspace WHERE workspace.id = $1 FOR KEY SHARE)
  AND EXISTS (SELECT 1 FROM agent WHERE agent.id = $4 FOR KEY SHARE)
RETURNING *;

-- name: GetSquad :one
SELECT * FROM squad WHERE id = $1;

-- name: GetSquadInWorkspace :one
SELECT * FROM squad WHERE id = $1 AND workspace_id = $2;

-- name: LockSquadForAutopilotAssignment :one
-- Stabilizes the squad-to-leader resolution while an active Autopilot is
-- created, retargeted, or resumed. FOR SHARE conflicts with an ordinary
-- leader_id update, so the caller subsequently locks the same leader Agent
-- whose row Runtime teardown serializes against.
SELECT * FROM squad
WHERE id = $1 AND workspace_id = $2
FOR SHARE;

-- name: LockSquadForUpdate :one
-- Squad leader changes take the exclusive side of the same lock used by
-- Autopilot assignment. The handler then locks the proposed leader Agent and
-- pauses active squad Autopilots when that Agent is unbound.
SELECT * FROM squad
WHERE id = $1 AND workspace_id = $2
FOR UPDATE;

-- name: ListSquads :many
SELECT * FROM squad WHERE workspace_id = $1 AND archived_at IS NULL ORDER BY created_at ASC;

-- name: ListSquadMemberPreviewRows :many
-- Static squad membership summary for list/hover previews. This deliberately
-- excludes derived runtime/task status; the squad detail members-status
-- endpoint owns live state.
SELECT
    sm.squad_id,
    sm.member_type,
    sm.member_id,
    sm.role
FROM squad_member sm
JOIN squad s ON s.id = sm.squad_id
WHERE s.workspace_id = $1 AND s.archived_at IS NULL
ORDER BY
    sm.squad_id ASC,
    (sm.member_type = 'agent' AND sm.member_id = s.leader_id) DESC,
    sm.created_at ASC;

-- name: ListSquadMemberPreviewRowsBySquad :many
SELECT
    sm.squad_id,
    sm.member_type,
    sm.member_id,
    sm.role
FROM squad_member sm
JOIN squad s ON s.id = sm.squad_id
WHERE sm.squad_id = $1
ORDER BY
    (sm.member_type = 'agent' AND sm.member_id = s.leader_id) DESC,
    sm.created_at ASC;

-- name: ListInvolvedSquadIDs :many
-- Squads whose issues count as the user's agents' work: squads led by an agent
-- the user owns. Must match the squad branch of issueTableInvolvedPredicate.
SELECT s.id
  FROM squad s
  JOIN agent a ON a.id = s.leader_id
 WHERE s.workspace_id = sqlc.arg(workspace_id)
   AND a.workspace_id = sqlc.arg(workspace_id)
   AND a.owner_id     = sqlc.arg(user_id);

-- name: UpdateSquad :one
UPDATE squad SET
    name = COALESCE(sqlc.narg('name'), name),
    description = COALESCE(sqlc.narg('description'), description),
    leader_id = COALESCE(sqlc.narg('leader_id'), leader_id),
    avatar_url = COALESCE(sqlc.narg('avatar_url'), avatar_url),
    instructions = COALESCE(sqlc.narg('instructions'), instructions),
    handoff_mode = COALESCE(sqlc.narg('handoff_mode'), handoff_mode),
    updated_at = now()
WHERE id = $1
RETURNING *;

-- name: ArchiveSquad :one
UPDATE squad SET archived_at = now(), archived_by = $2, updated_at = now()
WHERE id = $1
RETURNING *;

-- name: AddSquadMember :one
-- Takes FOR KEY SHARE on the squad, the lock the dropped squad_id foreign key
-- took, so the write is fenced against workspace teardown (see
-- LockWorkspaceSquadsForDelete). A squad deleted meanwhile writes no row
-- (pgx.ErrNoRows).
INSERT INTO squad_member (squad_id, member_type, member_id, role)
SELECT $1, $2, $3, $4
WHERE EXISTS (SELECT 1 FROM squad WHERE squad.id = $1 FOR KEY SHARE)
RETURNING *;

-- name: RemoveSquadMember :execrows
DELETE FROM squad_member
WHERE squad_id = $1 AND member_type = $2 AND member_id = $3;

-- name: DeleteSquadMembersByMember :exec
-- Squad membership carries no FK to member, so member removal must prune it in
-- the same application transaction: a re-invited user must not rejoin squads
-- silently. Scoped to the workspace so the user's squads elsewhere survive.
DELETE FROM squad_member AS sm
USING squad AS s
WHERE sm.squad_id = s.id
  AND s.workspace_id = sqlc.arg(workspace_id)
  AND sm.member_type = 'member'
  AND sm.member_id = sqlc.arg(user_id);

-- name: ListSquadMembers :many
-- A shared leader also needs personal setup. An explicit worker flag on
-- a promoted member only applies again after stepping down.
SELECT sm.id, sm.squad_id, sm.member_type, sm.member_id, sm.role, sm.created_at,
       ((sm.use_personal_runtime AND sm.member_id <> s.leader_id) OR a.id IS NOT NULL)::boolean AS use_personal_runtime
FROM squad_member sm
JOIN squad s ON s.id = sm.squad_id
LEFT JOIN agent a ON sm.member_type = 'agent' AND a.id = sm.member_id
    AND a.workspace_id = s.workspace_id
    AND a.share_definition AND a.definition_source_id IS NULL
WHERE sm.squad_id = $1 ORDER BY sm.created_at ASC;

-- name: UpdateSquadMemberRole :one
UPDATE squad_member SET role = $4
WHERE squad_id = $1 AND member_type = $2 AND member_id = $3
RETURNING *;

-- name: IsSquadMember :one
SELECT EXISTS(
    SELECT 1 FROM squad_member
    WHERE squad_id = $1 AND member_type = $2 AND member_id = $3
) AS is_member;

-- name: TransferSquadAssignees :exec
-- Transfer all issues assigned to a squad to the squad's leader agent.
UPDATE issue SET assignee_type = 'agent', assignee_id = $2, revision = revision + 1, updated_at = now()
WHERE assignee_type = 'squad' AND assignee_id = $1;

-- name: TransferSquadAutopilotsToLeader :exec
-- Mirrors TransferSquadAssignees for autopilot rows: when a squad is archived,
-- any autopilot still pointing at the squad would otherwise dangle and the
-- admission gate would skip every subsequent dispatch with "assignee squad
-- cannot be resolved". Rewrite the assignee in place to the leader agent so
-- the autopilot keeps firing under the same leader-only execution semantics
-- it had a moment before the archive (Path A from MUL-2429).
UPDATE autopilot
SET assignee_type = 'agent',
    assignee_id = $2,
    updated_at = now()
WHERE assignee_type = 'squad' AND assignee_id = $1;

-- name: ListSquadMemberStatusRows :many
-- Per-row join used to build the squad-members status view. One row per
-- (squad_member × in_flight_task); members with no in-flight task return a
-- single row with NULL task_* columns. Human members and agent members
-- with no agent row also return one row with NULL agent_/runtime_ columns.
-- waiting_local_directory stays in the row set so its issue remains visible,
-- but the handler only treats dispatched/running rows as working because the
-- squad status vocabulary has no queued bucket.
SELECT
    sm.id              AS squad_member_id,
    sm.member_type     AS member_type,
    sm.member_id       AS member_id,
    a.archived_at      AS agent_archived_at,
    ar.status          AS runtime_status,
    ar.last_seen_at    AS runtime_last_seen_at,
    atq.id             AS task_id,
    atq.status         AS task_status,
    atq.issue_id       AS task_issue_id,
    atq.dispatched_at  AS task_dispatched_at,
    i.number           AS issue_number,
    i.title            AS issue_title,
    i.status           AS issue_status
FROM squad_member sm
JOIN squad s ON s.id = sm.squad_id
LEFT JOIN agent a
       ON sm.member_type = 'agent' AND a.id = sm.member_id AND a.workspace_id = s.workspace_id
-- The author's own activity is not the activity of a shared role.
LEFT JOIN agent_runtime ar
       ON ar.id = a.runtime_id AND NOT sm.use_personal_runtime AND NOT a.share_definition
LEFT JOIN agent_task_queue atq
       ON atq.agent_id = a.id AND NOT sm.use_personal_runtime AND NOT a.share_definition
      AND atq.status IN ('dispatched', 'running', 'waiting_local_directory')
LEFT JOIN issue i
       ON i.id = atq.issue_id
WHERE sm.squad_id = $1
ORDER BY sm.created_at ASC, atq.dispatched_at DESC NULLS LAST;

-- name: ListSquadsByMember :many
-- Find all squads a given entity belongs to in a workspace.
SELECT s.* FROM squad s
JOIN squad_member sm ON sm.squad_id = s.id
WHERE s.workspace_id = $1 AND sm.member_type = $2 AND sm.member_id = $3
ORDER BY s.created_at ASC;

-- name: AddSquadDefinition :one
-- Do not silently convert a stale selection into an ordinary agent.
INSERT INTO squad_member (squad_id, member_type, member_id, role, use_personal_runtime)
SELECT s.id, 'agent', a.id, sqlc.arg(role), true
FROM squad s JOIN agent a ON a.workspace_id = s.workspace_id
WHERE s.id = sqlc.arg(squad_id) AND a.id = sqlc.arg(member_id)
  AND s.archived_at IS NULL AND s.leader_id <> a.id
  AND a.share_definition AND a.definition_source_id IS NULL
  AND a.archived_at IS NULL AND a.permission_mode = 'public_to'
RETURNING squad_member.*;

-- name: HasSquadAutopilot :one
-- Scheduled work has no interactive requester to choose a personal leader.
SELECT EXISTS (
    SELECT 1 FROM autopilot
    WHERE workspace_id = sqlc.arg(workspace_id) AND status <> 'archived'
      AND assignee_type = 'squad' AND assignee_id = sqlc.arg(squad_id)
)::boolean;

-- name: HasSquadDefinition :one
-- Explicit slots stay personal even if the source is revoked. The caller
-- checks the live grant, copy and runtime separately on dispatch and claim.
SELECT EXISTS (
    SELECT 1 FROM squad_member sm
    JOIN squad s ON s.id = sm.squad_id
    WHERE sm.squad_id = sqlc.arg(squad_id) AND s.workspace_id = sqlc.arg(workspace_id)
      AND sm.member_id = sqlc.arg(member_id) AND sm.member_type = 'agent'
      AND sm.member_id <> s.leader_id
      AND (sm.use_personal_runtime OR EXISTS (
          SELECT 1 FROM agent a WHERE a.id = sm.member_id AND a.workspace_id = s.workspace_id
            AND a.share_definition AND a.definition_source_id IS NULL
      ))
)::boolean;

-- name: ListSquadPersonalExecutors :many
-- Never pick an arbitrary computer when multiple personal copies exist.
SELECT a.* FROM agent a
WHERE a.workspace_id = sqlc.arg(workspace_id) AND a.kind = 'user'
  AND a.owner_id = sqlc.arg(owner_id) AND a.archived_at IS NULL
  AND a.definition_source_id = sqlc.arg(source_id)
LIMIT 2;

-- name: IsSquadWorker :one
-- Routing only. Never use indirect membership for management permissions.
SELECT EXISTS (
    SELECT 1 FROM squad_member sm
    JOIN squad s ON s.id = sm.squad_id
    JOIN agent a ON a.workspace_id = s.workspace_id AND a.id = sqlc.arg(agent_id)
    LEFT JOIN agent src ON src.id = a.definition_source_id AND src.workspace_id = s.workspace_id
        AND src.id <> s.leader_id AND src.share_definition AND src.definition_source_id IS NULL
    WHERE sm.squad_id = sqlc.arg(squad_id) AND sm.member_type = 'agent'
      AND (sm.member_id = a.id OR (sm.member_id <> s.leader_id AND sm.member_id = a.definition_source_id
          AND (sm.use_personal_runtime OR src.id IS NOT NULL)))
)::boolean;
