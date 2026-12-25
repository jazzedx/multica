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

-- name: CancelUnclaimedLeaderCopyTasks :many
-- The squad counterpart of CancelUnclaimedAssignmentTasks, for leader runs on
-- personal copies only: such a run can wait hours for its member's computer,
-- and must not start on an issue the squad no longer has. That includes a run a
-- platform rule queued and one on a copy of a leader replaced since; a check-in
-- a person or an agent scheduled is kept. A copy that the squad names as its
-- leader is an ordinary leader here.
UPDATE agent_task_queue task
SET status = 'cancelled', completed_at = now(), prepare_lease_expires_at = NULL,
    cancelled_by_type = sqlc.arg('cancelled_by_type'),
    cancelled_by_id = sqlc.narg('cancelled_by_id'),
    cancelled_by_name = sqlc.narg('cancelled_by_name')
FROM agent leader, squad
WHERE leader.id = task.agent_id
  AND squad.id = task.squad_id
  AND leader.definition_source_id IS NOT NULL
  AND leader.id <> squad.leader_id
  AND task.issue_id = @issue_id
  AND task.squad_id = @squad_id
  AND task.is_leader_task
  AND task.status IN ('queued', 'deferred')
  AND task.trigger_comment_id IS NULL
  AND cardinality(task.coalesced_comment_ids) = 0
  -- A wakeup's comment_thread_id is its rule's id, not a comment thread.
  AND (task.context->>'wakeup_system' IS NOT NULL
    OR (task.context->>'wakeup_id' IS NULL AND task.comment_thread_id IS NULL))
  AND COALESCE(task.context->>'channel_issue_media_pending', '') <> 'true'
RETURNING task.*;
