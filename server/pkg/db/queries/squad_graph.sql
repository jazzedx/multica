-- name: ListSquadGraphRuns :many
-- The runs a squad's graph draws: every run attributed to the squad that is
-- still in flight, plus the ones created or finished inside the window, newest
-- first. Scoped by the squad's agents first because agent_id is the indexed
-- column; the squad attribution then drops what those agents ran elsewhere.
-- upstream_* names the run whose comment or delegation caused this one. It is
-- read through the lineage column and falls back to the trigger comment's
-- author, so an edge survives an upstream run older than the window.
SELECT
    atq.id,
    atq.agent_id,
    atq.runtime_id,
    atq.issue_id,
    atq.status,
    atq.is_leader_task,
    atq.created_at,
    atq.started_at,
    atq.completed_at,
    atq.failure_reason,
    atq.retry_of_task_id,
    atq.rerun_of_task_id,
    atq.originator_user_id,
    up.id          AS upstream_task_id,
    up.agent_id    AS upstream_agent_id,
    c.author_type  AS trigger_author_type,
    c.author_id    AS trigger_author_id
FROM agent_task_queue atq
LEFT JOIN comment c
       ON c.id = atq.trigger_comment_id
LEFT JOIN agent_task_queue up
       ON up.id = COALESCE(atq.delegated_from_task_id, c.source_task_id)
WHERE atq.agent_id = ANY(sqlc.arg('agent_ids')::uuid[])
  AND COALESCE(atq.usage_squad_id, atq.squad_id) = sqlc.arg('squad_id')::uuid
  AND atq.issue_id IS NOT NULL
  AND (
        atq.status IN ('queued', 'deferred', 'dispatched', 'running', 'waiting_local_directory')
     OR atq.created_at >= sqlc.arg('since')::timestamptz
     OR atq.completed_at >= sqlc.arg('since')::timestamptz
  )
ORDER BY atq.created_at DESC, atq.id DESC
LIMIT sqlc.arg('row_limit');

-- name: ListSquadGraphToolCalls :many
-- Tool-call totals for the runs on a squad's graph, with the newest call so a
-- running node can name what it is doing. last_seq lets a client ignore a
-- streamed frame the snapshot already counted.
SELECT
    tm.task_id,
    COUNT(*)::int AS tool_calls,
    MAX(tm.seq)::int AS last_seq,
    COALESCE((ARRAY_AGG(tm.tool ORDER BY tm.seq DESC))[1], '')::text AS last_tool
FROM task_message tm
WHERE tm.task_id = ANY(sqlc.arg('task_ids')::uuid[])
  AND tm.type = 'tool_use'
GROUP BY tm.task_id;

-- name: ListSquadGraphIssues :many
-- The issues on a squad's graph: the ones its runs touched, and the open ones
-- assigned to the squad whether or not a run has started. assigned_rank caps
-- the second set to the most recently updated so a long backlog cannot swamp
-- the picture; issues with runs are always kept.
WITH assigned AS (
    SELECT i.id
    FROM issue i
    WHERE i.workspace_id = sqlc.arg('workspace_id')
      AND i.assignee_type = 'squad'
      AND i.assignee_id = sqlc.arg('squad_id')::uuid
      AND i.status NOT IN ('done', 'cancelled')
      AND NOT EXISTS (
            SELECT 1 FROM issue_status s
            WHERE s.workspace_id = i.workspace_id
              AND s.key = i.status
              AND s.category IN ('done', 'closed')
      )
    ORDER BY i.updated_at DESC
    LIMIT sqlc.arg('assigned_limit')
)
SELECT
    i.id,
    i.number,
    i.title,
    i.status,
    i.assignee_type,
    i.assignee_id,
    i.parent_issue_id,
    i.project_id,
    i.creator_type,
    i.creator_id,
    i.updated_at
FROM issue i
WHERE i.workspace_id = sqlc.arg('workspace_id')
  AND (
        i.id = ANY(sqlc.arg('issue_ids')::uuid[])
     OR i.id IN (SELECT id FROM assigned)
  )
ORDER BY i.number;
