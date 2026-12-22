-- name: GetLatestSquadLeaderOriginator :one
-- Who the latest leader run of this squad on this issue was for. A leader run
-- without a person behind it says nothing about whose copy to use, so it is
-- skipped rather than hiding the person before it.
SELECT originator_user_id FROM agent_task_queue
WHERE issue_id = sqlc.arg(issue_id) AND squad_id = sqlc.arg(squad_id)
  AND is_leader_task AND originator_user_id IS NOT NULL
ORDER BY created_at DESC, id DESC
LIMIT 1;
