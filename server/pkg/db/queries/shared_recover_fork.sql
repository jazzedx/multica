-- name: LockSquadIssuesForArchive :many
-- Every issue the squad holds, closed ones included, locked in one order so
-- that nobody reassigns one while the archive decides who takes it over.
SELECT * FROM issue
WHERE workspace_id = sqlc.arg(workspace_id) AND assignee_type = 'squad' AND assignee_id = sqlc.arg(squad_id)
ORDER BY id
FOR NO KEY UPDATE;

-- name: HandOverSquadIssues :exec
-- The shared-leader counterpart of TransferSquadAssignees. Without an agent
-- the issues become unassigned.
UPDATE issue
SET assignee_type = CASE WHEN sqlc.narg(agent_id)::uuid IS NULL THEN NULL ELSE 'agent' END,
    assignee_id = sqlc.narg(agent_id)::uuid,
    revision = revision + 1, updated_at = now()
WHERE id = ANY(sqlc.arg(issue_ids)::uuid[]) AND assignee_type = 'squad' AND assignee_id = sqlc.arg(squad_id);
