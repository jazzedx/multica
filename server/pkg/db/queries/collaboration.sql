-- The workspace collaboration snapshot: every agent's runs and the issues they
-- belong to, read once and drawn three ways (by agent, by squad, by task).
-- Narrowed to one squad, it is what that squad's own run graph draws.

-- name: ListCollaborationRuns :many
-- The runs on issues a workspace's boards draw: the ones still in flight, plus
-- the ones created or finished inside the window. The three sets are picked
-- apart so each can use an index: (agent_id, status) for what is in flight,
-- the history-page index for what was created (its predicate is repeated
-- here, which also leaves out an escalation placeholder that never started),
-- and the terminal completed_at index for what finished.
-- Agents the caller may not see are left out here, not after the limit, so
-- they cannot crowd the caller's own runs out of it. So are the runs of
-- issue_only_agent_ids (colleagues' personal copies) on issues in projects the
-- caller may not see: those agents are shown only at work the caller can read.
-- The optional squad
-- filter is ahead of the limit for the same reason, and inside each of the
-- three sets rather than on the joined rows: a condition out there is not
-- pushed into them, and one squad's read would collect and fetch the whole
-- workspace's runs to keep a few. When the limit cuts, the oldest finished
-- runs go first: a run still in flight is never dropped for a newer finished
-- one.
-- squad_id is the squad a run is attributed to, read the way usage is:
-- usage_squad_id, else squad_id. A run a squad's agent made outside the
-- squad carries neither and is not that squad's run.
-- delegated_from_* is the lineage column's own upstream. It is only the
-- fallback: a queued run that absorbed a later comment has it rewritten to
-- that comment's source, so the upstreams are read per comment by
-- ListCollaborationRunSources.
WITH picked AS (
    SELECT atq.id
    FROM agent_task_queue atq
    JOIN agent a ON a.id = atq.agent_id
    WHERE a.workspace_id = sqlc.arg('workspace_id')
      AND atq.issue_id IS NOT NULL
      AND atq.status IN ('queued', 'deferred', 'dispatched', 'running', 'waiting_local_directory')
      AND (sqlc.narg('squad_id')::uuid IS NULL OR COALESCE(atq.usage_squad_id, atq.squad_id) = sqlc.narg('squad_id')::uuid)
    UNION
    SELECT atq.id
    FROM agent_task_queue atq
    JOIN agent a ON a.id = atq.agent_id
    WHERE a.workspace_id = sqlc.arg('workspace_id')
      AND atq.issue_id IS NOT NULL
      AND atq.created_at >= sqlc.arg('since')::timestamptz
      AND NOT (atq.escalation_for_task_id IS NOT NULL AND atq.started_at IS NULL AND atq.status IN ('deferred', 'cancelled'))
      AND (sqlc.narg('squad_id')::uuid IS NULL OR COALESCE(atq.usage_squad_id, atq.squad_id) = sqlc.narg('squad_id')::uuid)
    UNION
    SELECT atq.id
    FROM agent_task_queue atq
    JOIN agent a ON a.id = atq.agent_id
    WHERE a.workspace_id = sqlc.arg('workspace_id')
      AND atq.issue_id IS NOT NULL
      AND atq.completed_at >= sqlc.arg('since')::timestamptz
      AND atq.status IN ('completed', 'failed', 'cancelled')
      AND (sqlc.narg('squad_id')::uuid IS NULL OR COALESCE(atq.usage_squad_id, atq.squad_id) = sqlc.narg('squad_id')::uuid)
)
SELECT
    atq.id,
    atq.agent_id,
    atq.runtime_id,
    atq.issue_id,
    atq.status,
    atq.is_leader_task,
    COALESCE(atq.usage_squad_id, atq.squad_id)::uuid AS squad_id,
    atq.created_at,
    atq.started_at,
    atq.completed_at,
    atq.failure_reason,
    atq.transcript_purged_at,
    atq.transcript_purged_by,
    atq.retry_of_task_id,
    atq.rerun_of_task_id,
    atq.originator_user_id,
    atq.accountable_user_id,
    df.id          AS delegated_from_task_id,
    df.agent_id    AS delegated_from_agent_id,
    COALESCE(df.usage_squad_id, df.squad_id)::uuid AS delegated_from_squad_id,
    c.author_type  AS trigger_author_type,
    c.author_id    AS trigger_author_id
FROM picked p
JOIN agent_task_queue atq
  ON atq.id = p.id
LEFT JOIN comment c
       ON c.id = atq.trigger_comment_id
LEFT JOIN agent_task_queue df
       ON df.id = atq.delegated_from_task_id
WHERE NOT (atq.agent_id = ANY(COALESCE(sqlc.narg('hidden_agent_ids')::uuid[], '{}'::uuid[])))
  AND NOT (atq.agent_id = ANY(COALESCE(sqlc.narg('issue_only_agent_ids')::uuid[], '{}'::uuid[]))
           AND EXISTS (SELECT 1 FROM issue i WHERE i.id = atq.issue_id
                         AND COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
ORDER BY
    (atq.status IN ('queued', 'deferred', 'dispatched', 'running', 'waiting_local_directory')) DESC,
    atq.created_at DESC,
    atq.id DESC
LIMIT sqlc.arg('row_limit');

-- name: ListCollaborationRunSources :many
-- The runs that caused each run in the snapshot, one row per agent-written
-- comment the run answers: that comment's source_task_id is an upstream run.
-- A run answers its trigger comment and the earlier ones folded into it while
-- it was queued; once claimed, delivered_comment_ids is the receipt of what
-- it was actually handed. An upstream older than the window is still named,
-- with the squad it ran for, so a reader that does not have the upstream run
-- can still say where the work came from.
SELECT
    atq.id                                              AS task_id,
    c.id                                                AS comment_id,
    (c.id IS NOT DISTINCT FROM atq.trigger_comment_id)::bool AS is_trigger,
    up.id                                               AS source_task_id,
    up.agent_id                                         AS source_agent_id,
    COALESCE(up.usage_squad_id, up.squad_id)::uuid      AS source_squad_id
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

-- name: ListCollaborationToolCalls :many
-- Tool-call totals for runs in flight, with the newest call so a running run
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

-- name: ListCollaborationUnattachedRuns :many
-- Runs that belong to no issue, counted per agent and kind, so the boards can
-- say how much of the window's work they do not draw. The kind is read with
-- the precedence ListDashboardUsageBySource uses. Picked in the same three
-- sets as ListCollaborationRuns, for the same indexes.
WITH picked AS (
    SELECT atq.id
    FROM agent_task_queue atq
    JOIN agent a ON a.id = atq.agent_id
    WHERE a.workspace_id = sqlc.arg('workspace_id')
      AND atq.issue_id IS NULL
      AND atq.status IN ('queued', 'deferred', 'dispatched', 'running', 'waiting_local_directory')
    UNION
    SELECT atq.id
    FROM agent_task_queue atq
    JOIN agent a ON a.id = atq.agent_id
    WHERE a.workspace_id = sqlc.arg('workspace_id')
      AND atq.issue_id IS NULL
      AND atq.created_at >= sqlc.arg('since')::timestamptz
      AND NOT (atq.escalation_for_task_id IS NOT NULL AND atq.started_at IS NULL AND atq.status IN ('deferred', 'cancelled'))
    UNION
    SELECT atq.id
    FROM agent_task_queue atq
    JOIN agent a ON a.id = atq.agent_id
    WHERE a.workspace_id = sqlc.arg('workspace_id')
      AND atq.issue_id IS NULL
      AND atq.completed_at >= sqlc.arg('since')::timestamptz
      AND atq.status IN ('completed', 'failed', 'cancelled')
)
SELECT
    atq.agent_id,
    (CASE
        WHEN atq.chat_session_id IS NOT NULL THEN 'chat'
        WHEN atq.autopilot_run_id IS NOT NULL THEN 'autopilot'
        ELSE 'other'
    END)::text AS kind,
    COUNT(*)::int AS runs,
    COUNT(*) FILTER (
        WHERE atq.status IN ('queued', 'deferred', 'dispatched', 'running', 'waiting_local_directory')
    )::int AS in_flight,
    COUNT(*) FILTER (WHERE atq.status = 'failed')::int AS failed
FROM picked p
JOIN agent_task_queue atq
  ON atq.id = p.id
GROUP BY 1, 2
ORDER BY 1, 2;

-- name: ListCollaborationIssues :many
-- The issues the boards draw, as whole trees: the issues the window's runs
-- touched and the open ones assigned to an agent or a squad that no run in
-- the window touched (the most recently updated, capped), then everything
-- under the top of each one's tree. With squad_id, that assigned backlog is
-- the one squad's alone.
--
-- Only issues the caller may see take part, from the first step: a hidden
-- issue is not a seed, is not walked through and is not returned, so it can
-- neither bring a tree into the snapshot nor take a place under a cap. The
-- top of a tree is therefore the topmost issue the caller can see: one with
-- no parent, one whose parent is hidden or gone, or, on a chain deeper than
-- the walk goes, the issue the walk stopped at. root_id names it, and is
-- always an issue in the result unless the row limit cut it.
--
-- listed is false for an issue that is here only as part of a tree; when the
-- row limit cuts, those go first. backlog_truncated says the assigned backlog
-- was longer than its cap.
WITH RECURSIVE backlog AS (
    SELECT i.id, i.parent_issue_id, ROW_NUMBER() OVER (ORDER BY i.updated_at DESC, i.id DESC) AS rank
    FROM issue i
    WHERE i.workspace_id = sqlc.arg('workspace_id')
      AND i.assignee_type IN ('agent', 'squad')
      AND (sqlc.narg('squad_id')::uuid IS NULL OR (i.assignee_type = 'squad' AND i.assignee_id = sqlc.narg('squad_id')::uuid))
      AND i.status NOT IN ('done', 'cancelled')
      AND NOT EXISTS (
            SELECT 1 FROM issue_status s
            WHERE s.workspace_id = i.workspace_id
              AND s.key = i.status
              AND s.category IN ('done', 'closed')
      )
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
      -- An issue the window's runs touched is drawn anyway; the cap is for
      -- the ones that would otherwise not be.
      AND NOT (i.id = ANY(sqlc.arg('issue_ids')::uuid[]))
    ORDER BY i.updated_at DESC, i.id DESC
    LIMIT sqlc.arg('backlog_limit')::int + 1
),
seed AS (
    SELECT i.id, i.parent_issue_id
    FROM issue i
    WHERE i.workspace_id = sqlc.arg('workspace_id')
      AND i.id = ANY(sqlc.arg('issue_ids')::uuid[])
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
    UNION
    SELECT b.id, b.parent_issue_id
    FROM backlog b
    WHERE b.rank <= sqlc.arg('backlog_limit')::int
),
up AS (
    SELECT s.id, s.parent_issue_id, 0 AS depth
    FROM seed s
    UNION ALL
    SELECT p.id, p.parent_issue_id, u.depth + 1
    FROM issue p
    JOIN up u ON p.id = u.parent_issue_id
    WHERE p.workspace_id = sqlc.arg('workspace_id')
      AND u.depth < 20
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(p.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
),
roots AS (
    SELECT DISTINCT u.id
    FROM up u
    WHERE u.parent_issue_id IS NULL
       OR u.depth = 20
       OR NOT EXISTS (
            SELECT 1 FROM issue p
            WHERE p.id = u.parent_issue_id
              AND p.workspace_id = sqlc.arg('workspace_id')
              AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(p.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
       )
),
tree AS (
    SELECT r.id, r.id AS root_id, 0 AS depth
    FROM roots r
    UNION ALL
    SELECT c.id, t.root_id, t.depth + 1
    FROM issue c
    JOIN tree t ON c.parent_issue_id = t.id
    WHERE c.workspace_id = sqlc.arg('workspace_id')
      AND t.depth < 20
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(c.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
),
-- On a chain deeper than the walk, an issue is under the tree's real top and
-- under the issue the walk stopped at. The longer path is the truer one.
placed AS (
    SELECT DISTINCT ON (t.id) t.id, t.root_id
    FROM tree t
    ORDER BY t.id, t.depth DESC
)
SELECT
    i.id,
    i.number,
    i.title,
    COALESCE(i.description, '')::text AS description,
    i.status,
    i.assignee_type,
    i.assignee_id,
    i.parent_issue_id,
    i.project_id,
    i.creator_type,
    i.creator_id,
    i.requester_user_id,
    i.created_at,
    i.updated_at,
    p.root_id::uuid AS root_id,
    (i.id IN (SELECT s.id FROM seed s) OR i.id = p.root_id)::bool AS listed,
    EXISTS (SELECT 1 FROM backlog b WHERE b.rank > sqlc.arg('backlog_limit')::int)::bool AS backlog_truncated
FROM placed p
JOIN issue i ON i.id = p.id
ORDER BY listed DESC, i.updated_at DESC, i.id DESC
LIMIT sqlc.arg('row_limit');

-- name: ListCollaborationHiddenIssueIDs :many
-- Which of these issues are in a project the caller may not see. A run on one
-- stays in the snapshot without its issue.
SELECT i.id
FROM issue i
WHERE i.workspace_id = sqlc.arg('workspace_id')
  AND i.id = ANY(sqlc.arg('issue_ids')::uuid[])
  AND COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.arg('hidden_project_ids')::uuid[]);

-- name: ListCollaborationIssueRequesters :many
-- Who asked for each issue, where the issue itself does not say: the person
-- behind its first run ever, which is the run its chain started at. Read from
-- the whole history, not the window, so an issue's requester does not change
-- with the time range. user_id is null when nobody is behind that run.
SELECT DISTINCT ON (atq.issue_id)
    atq.issue_id,
    COALESCE(atq.accountable_user_id, atq.originator_user_id)::uuid AS user_id
FROM agent_task_queue atq
WHERE atq.issue_id = ANY(sqlc.arg('issue_ids')::uuid[])
ORDER BY atq.issue_id, atq.created_at, atq.id;
