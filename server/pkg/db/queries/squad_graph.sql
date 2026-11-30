-- name: ListSquadGraphRuns :many
-- The runs a squad's graph draws: every run attributed to the squad that is
-- still in flight, plus the ones created or finished inside the window, newest
-- first. Scoped by the squad's agents first because agent_id is the indexed
-- column; the squad attribution then drops what those agents ran elsewhere.
-- delegated_from_* is the lineage column's own upstream. It is only the
-- fallback: a queued run that absorbed a later comment has it rewritten to
-- that comment's source, so the upstreams are read per comment by
-- ListSquadGraphRunSources.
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
    atq.accountable_user_id,
    df.id          AS delegated_from_task_id,
    df.agent_id    AS delegated_from_agent_id,
    c.author_type  AS trigger_author_type,
    c.author_id    AS trigger_author_id
FROM agent_task_queue atq
LEFT JOIN comment c
       ON c.id = atq.trigger_comment_id
LEFT JOIN agent_task_queue df
       ON df.id = atq.delegated_from_task_id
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

-- name: ListSquadGraphRunSources :many
-- The runs that caused each run on the graph, one row per agent-written
-- comment the run answers: that comment's source_task_id is an upstream run.
-- A run answers its trigger comment and the earlier ones folded into it while
-- it was queued; once claimed, delivered_comment_ids is the receipt of what
-- it was actually handed. An upstream older than the window is still named.
SELECT
    atq.id                                              AS task_id,
    c.id                                                AS comment_id,
    (c.id IS NOT DISTINCT FROM atq.trigger_comment_id)::bool AS is_trigger,
    up.id                                               AS source_task_id,
    up.agent_id                                         AS source_agent_id
FROM agent_task_queue atq
JOIN comment c
  ON c.id = ANY(
        CASE
            WHEN atq.status IN ('queued', 'deferred') OR cardinality(atq.delivered_comment_ids) = 0
                THEN array_append(atq.coalesced_comment_ids, atq.trigger_comment_id)
            ELSE array_append(atq.delivered_comment_ids, atq.trigger_comment_id)
        END
     )
JOIN agent_task_queue up
  ON up.id = c.source_task_id
WHERE atq.id = ANY(sqlc.arg('task_ids')::uuid[])
  AND c.author_type = 'agent'
ORDER BY atq.id, c.created_at, c.id;

-- name: ListSquadGraphToolCalls :many
-- Tool-call totals for runs in flight, with the newest call so a running node
-- can name what it is doing. last_seq lets a client ignore a streamed frame
-- the snapshot already counted. The caller passes only runs in flight: this
-- reads every message of each run, and a finished run's calls are in its
-- transcript.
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
-- assigned to the squad whether or not a run has started. The second set is
-- capped to the most recently updated so a long backlog cannot swamp the
-- picture. assigned_rank is an issue's place in that set, newest first, and 0
-- for an issue that is here only because a run touched it; the caller asks
-- for one row past its cap to learn whether the backlog was cut.
WITH assigned AS (
    SELECT i.id, ROW_NUMBER() OVER (ORDER BY i.updated_at DESC, i.id DESC) AS rank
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
    ORDER BY i.updated_at DESC, i.id DESC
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
    i.updated_at,
    COALESCE(a.rank, 0)::int AS assigned_rank
FROM issue i
LEFT JOIN assigned a ON a.id = i.id
WHERE i.workspace_id = sqlc.arg('workspace_id')
  AND (
        i.id = ANY(sqlc.arg('issue_ids')::uuid[])
     OR a.id IS NOT NULL
  )
ORDER BY i.number;
