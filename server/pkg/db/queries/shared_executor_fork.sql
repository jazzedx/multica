-- name: GetLatestSquadLeaderOriginator :one
-- Who the latest leader run of this squad on this issue was for. A leader run
-- without a person behind it says nothing about whose copy to use, so it is
-- skipped rather than hiding the person before it.
SELECT originator_user_id FROM agent_task_queue
WHERE issue_id = sqlc.arg(issue_id) AND squad_id = sqlc.arg(squad_id)
  AND is_leader_task AND originator_user_id IS NOT NULL
ORDER BY created_at DESC, id DESC
LIMIT 1;

-- name: HasDefinitionCopy :one
-- Whether the person ever set up a copy of this agent. Archived copies count:
-- tidying up a copy that stopped working must not hand the work to the author.
SELECT EXISTS (
    SELECT 1 FROM agent a
    WHERE a.workspace_id = sqlc.arg(workspace_id) AND a.owner_id = sqlc.arg(owner_id)
      AND a.kind = 'user' AND a.definition_source_id = sqlc.arg(source_id)
)::boolean;

-- name: FindPendingWakeupTaskFor :one
-- FindPendingWakeupTask narrowed to the run of one agent for one person.
SELECT * FROM agent_task_queue
WHERE context->>'wakeup_id' = sqlc.arg(wakeup_id)::text AND status IN ('queued', 'dispatched')
  AND agent_id = sqlc.arg(agent_id) AND originator_user_id = sqlc.arg(originator_user_id)::uuid
ORDER BY created_at LIMIT 1 FOR UPDATE;
