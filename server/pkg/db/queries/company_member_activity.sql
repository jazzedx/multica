-- Company-wide usage (VTX-310): the member activity of every workspace in the
-- instance, for the company admins of the admin workspace. Same definitions as
-- dashboard_member_activity.sql, with "workspace = one" widened to "workspace
-- in the set", grouped per workspace so the handler can fold them. No
-- hidden_project_ids: the company view counts every project, counts only.

-- name: ListCompanyWorkspaces :many
-- The owner email and name are the earliest owner member's, so the page can
-- group the workspaces by company from the email domain and show who owns
-- the workspace; empty when a workspace has no owner row.
SELECT w.id, w.name, w.slug,
       (SELECT count(*)::bigint
        FROM member m JOIN "user" u ON u.id = m.user_id
        WHERE m.workspace_id = w.id AND u.kind = 'human') AS members,
       COALESCE((SELECT u.email::text
        FROM member m JOIN "user" u ON u.id = m.user_id
        WHERE m.workspace_id = w.id AND m.role = 'owner'
        ORDER BY m.created_at, m.id
        LIMIT 1), '')::text AS owner_email,
       COALESCE((SELECT u.name::text
        FROM member m JOIN "user" u ON u.id = m.user_id
        WHERE m.workspace_id = w.id AND m.role = 'owner'
        ORDER BY m.created_at, m.id
        LIMIT 1), '')::text AS owner_name,
       w.created_at
FROM workspace w
ORDER BY w.created_at, w.id;

-- name: ListCompanyMemberActivityChats :many
-- Chats a person opened and then wrote in. A group channel's session names the
-- person who installed the channel as its creator, so it is nobody's chat.
SELECT cs.workspace_id,
       cs.creator_id AS user_id,
       to_char(cs.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM chat_session cs
LEFT JOIN channel_chat_session_binding b ON b.chat_session_id = cs.id
JOIN member mem ON mem.workspace_id = cs.workspace_id AND mem.user_id = cs.creator_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE cs.workspace_id = ANY(@workspace_ids::uuid[])
  AND cs.created_at >= @since::timestamptz AND cs.created_at < @until::timestamptz
  AND b.chat_type IS DISTINCT FROM 'group'
  AND EXISTS (
      SELECT 1 FROM chat_message m
      LEFT JOIN agent_task_queue t ON t.id = m.task_id
      LEFT JOIN channel_task_delivery d ON d.task_id = m.task_id
      WHERE m.chat_session_id = cs.id AND m.role = 'user' AND m.message_kind = 'message'
        AND m.wakeup_id IS NULL
        AND COALESCE(t.context->>'chat_input_actor_type', 'member') = 'member'
        AND (NOT m.channel_ingested OR COALESCE(b.chat_type, d.chat_type, 'group') = 'p2p'))
GROUP BY 1, 2, 3;

-- name: ListCompanyMemberActivityMessages :many
-- Messages people wrote. message_kind leaves out wakeups, the onboarding
-- kickoff and channel commands; the task's input stamp leaves out messages an
-- agent sent through the chat API. The sender of a group channel's message is
-- not stored, so from_group rows must not be credited to user_id. A channel
-- message whose chat type is no longer known counts as one of those.
SELECT cs.workspace_id,
       cs.creator_id AS user_id,
       to_char(m.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       (m.channel_ingested AND COALESCE(b.chat_type, d.chat_type, 'group') <> 'p2p')::boolean AS from_group,
       count(*)::bigint AS total
FROM chat_session cs
JOIN chat_message m ON m.chat_session_id = cs.id
LEFT JOIN channel_chat_session_binding b ON b.chat_session_id = cs.id
LEFT JOIN channel_task_delivery d ON d.task_id = m.task_id
LEFT JOIN agent_task_queue t ON t.id = m.task_id
JOIN member mem ON mem.workspace_id = cs.workspace_id AND mem.user_id = cs.creator_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE cs.workspace_id = ANY(@workspace_ids::uuid[])
  AND m.created_at >= @since::timestamptz AND m.created_at < @until::timestamptz
  AND m.role = 'user' AND m.message_kind = 'message' AND m.wakeup_id IS NULL
  AND COALESCE(t.context->>'chat_input_actor_type', 'member') = 'member'
GROUP BY 1, 2, 3, 4;

-- name: ListCompanyMemberActivityIssues :many
SELECT i.workspace_id,
       i.creator_id AS user_id,
       to_char(i.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM issue i
JOIN member mem ON mem.workspace_id = i.workspace_id AND mem.user_id = i.creator_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE i.workspace_id = ANY(@workspace_ids::uuid[]) AND i.creator_type = 'member'
  AND i.created_at >= @since::timestamptz AND i.created_at < @until::timestamptz
GROUP BY 1, 2, 3;

-- name: ListCompanyMemberActivityComments :many
SELECT c.workspace_id,
       c.author_id AS user_id,
       to_char(c.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS total
FROM comment c
JOIN member mem ON mem.workspace_id = c.workspace_id AND mem.user_id = c.author_id
JOIN "user" u ON u.id = mem.user_id AND u.kind = 'human'
WHERE c.workspace_id = ANY(@workspace_ids::uuid[])
  AND c.author_type = 'member' AND c.deleted_at IS NULL
  AND c.created_at >= @since::timestamptz AND c.created_at < @until::timestamptz
GROUP BY 1, 2, 3;

-- name: ListUserWorkspaceRoles :many
-- The viewer's role in each workspace, to decide which detail rows link into
-- that workspace. Workspaces the viewer is not a member of are simply absent.
SELECT m.workspace_id, m.role
FROM member m
WHERE m.user_id = @user_id::uuid;

-- name: ListCompanyMemberUserIDs :many
-- Distinct people across all workspaces, for the company member count.
SELECT DISTINCT m.user_id
FROM member m JOIN "user" u ON u.id = m.user_id
WHERE u.kind = 'human';

-- name: ListCompanyAgentCounts :many
-- Live user-created agents per workspace. System agents are internal
-- plumbing and archived agents are gone from the workspace list.
SELECT a.workspace_id, count(*)::bigint AS total
FROM agent a
WHERE a.workspace_id = ANY(@workspace_ids::uuid[])
  AND a.kind = 'user' AND a.archived_at IS NULL
GROUP BY 1;

-- name: ListCompanyAgentRuns :many
-- Terminal runs per workspace and completion day (viewer timezone). A run
-- counts on the day it finished, so the period totals add up to the daily
-- buckets. Cancelled runs are kept apart and do not enter the success rate.
SELECT a.workspace_id,
       to_char(t.completed_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       t.status::text AS status,
       count(*)::bigint AS total
FROM agent_task_queue t
JOIN agent a ON a.id = t.agent_id
WHERE a.workspace_id = ANY(@workspace_ids::uuid[])
  AND t.status IN ('completed', 'failed', 'cancelled')
  AND t.completed_at >= @since::timestamptz AND t.completed_at < @until::timestamptz
GROUP BY 1, 2, 3;

-- name: ListCompanyIssueOutcomes :many
-- Tasks created in the window, by workspace and creation day, with their state
-- at the window end. Done/closed follow the workspace status catalog; a
-- workspace without a catalog row falls back to the built-in status keys.
SELECT i.workspace_id,
       to_char(i.created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS created,
       count(*) FILTER (WHERE COALESCE(s.category,
           CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'done')::bigint AS done,
       count(*) FILTER (WHERE COALESCE(s.category,
           CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'closed')::bigint AS closed
FROM issue i
LEFT JOIN issue_status s ON s.workspace_id = i.workspace_id AND s.key = i.status
WHERE i.workspace_id = ANY(@workspace_ids::uuid[])
  AND i.created_at >= @since::timestamptz AND i.created_at < @until::timestamptz
GROUP BY 1, 2;

-- name: ListCompanyIssueCompletions :many
-- Tasks that entered a done-category status in the window, by completion day.
-- A task counts once, on the day it first completed in the window; tasks
-- created already done (quick-created or imported) count on their creation
-- day when no done transition is recorded for them.
WITH catalog AS (
    SELECT workspace_id, key, category FROM issue_status
    WHERE workspace_id = ANY(@workspace_ids::uuid[])
), moves AS (
    SELECT a.workspace_id, a.issue_id, a.created_at,
           COALESCE(n.category, CASE a.details->>'to' WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) AS new_category,
           COALESCE(o.category, CASE a.details->>'from' WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) AS old_category
    FROM activity_log a
    LEFT JOIN catalog n ON n.workspace_id = a.workspace_id AND n.key = a.details->>'to'
    LEFT JOIN catalog o ON o.workspace_id = a.workspace_id AND o.key = a.details->>'from'
    WHERE a.workspace_id = ANY(@workspace_ids::uuid[])
      AND a.action = 'status_changed'
      AND a.created_at >= @since::timestamptz AND a.created_at < @until::timestamptz
), completed AS (
    SELECT DISTINCT ON (workspace_id, issue_id) workspace_id, issue_id, created_at
    FROM moves
    WHERE new_category = 'done' AND COALESCE(old_category = 'done', false) = false
    ORDER BY workspace_id, issue_id, created_at
), born_done AS (
    SELECT i.workspace_id, i.id AS issue_id, i.created_at
    FROM issue i
    LEFT JOIN catalog s ON s.workspace_id = i.workspace_id AND s.key = i.status
    WHERE i.workspace_id = ANY(@workspace_ids::uuid[])
      AND i.created_at >= @since::timestamptz AND i.created_at < @until::timestamptz
      AND COALESCE(s.category, CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'done'
      AND NOT EXISTS (
          SELECT 1 FROM activity_log a
          LEFT JOIN catalog n ON n.workspace_id = a.workspace_id AND n.key = a.details->>'to'
          WHERE a.issue_id = i.id AND a.action = 'status_changed'
            AND a.created_at >= @since::timestamptz AND a.created_at < @until::timestamptz
            AND COALESCE(n.category, CASE a.details->>'to' WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'done'
      )
)
SELECT workspace_id,
       to_char(created_at AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       count(*)::bigint AS completed
FROM (
    SELECT workspace_id, created_at FROM completed
    UNION ALL
    SELECT workspace_id, created_at FROM born_done
) done_events
GROUP BY 1, 2;

-- name: ListCompanyModelUsage :many
-- Token and cost aggregates per provider/model across all workspaces, from the
-- hourly rollup. Keeps the uncosted split so the client can price unpriced
-- tokens with its rate table while provider-reported cost stays exact.
SELECT LOWER(provider)::text AS provider,
       model,
       COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
       COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
       COALESCE(SUM(cache_read_tokens), 0)::bigint AS cache_read_tokens,
       COALESCE(SUM(cache_write_tokens), 0)::bigint AS cache_write_tokens,
       COALESCE(SUM(cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
       COALESCE(SUM(COALESCE(uncosted_input_tokens, input_tokens)), 0)::bigint AS uncosted_input_tokens,
       COALESCE(SUM(COALESCE(uncosted_output_tokens, output_tokens)), 0)::bigint AS uncosted_output_tokens,
       COALESCE(SUM(COALESCE(uncosted_cache_read_tokens, cache_read_tokens)), 0)::bigint AS uncosted_cache_read_tokens,
       COALESCE(SUM(COALESCE(uncosted_cache_write_tokens, cache_write_tokens)), 0)::bigint AS uncosted_cache_write_tokens
FROM task_usage_hourly
WHERE workspace_id = ANY(@workspace_ids::uuid[])
  AND bucket_hour >= @since::timestamptz AND bucket_hour < @until::timestamptz
GROUP BY 1, 2
ORDER BY SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) DESC, 1, 2;

-- name: ListCompanyWorkspaceRepositoryCounts :many
-- Connected repositories per workspace, as configured in workspace.repos.
SELECT w.id AS workspace_id,
       COALESCE(CASE WHEN jsonb_typeof(w.repos) = 'array'
                     THEN jsonb_array_length(w.repos) ELSE 0 END, 0)::bigint AS total
FROM workspace w
WHERE w.id = ANY(@workspace_ids::uuid[]);

-- name: ListCompanyRepositoryCodeStats :many
-- Committed lines per workspace from the cached repository history. Each
-- commit is stored once per member's history copy, so the rows are deduped
-- on (workspace, repository, sha); a commit counts on its committed_at day.
-- Cached rows often omit diff stats; the per-commit stats table fills them.
WITH commits AS (
    SELECT DISTINCT ON (h.workspace_id, h.repository_id, r->>'sha')
           h.workspace_id,
           COALESCE((r->>'additions')::bigint, s.additions, 0) AS additions,
           COALESCE((r->>'deletions')::bigint, s.deletions, 0) AS deletions,
           NULLIF(r->>'committed_at', '')::timestamptz AS committed_at
    FROM repository_activity_history h
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(h.history->'Rows') = 'array' THEN h.history->'Rows' ELSE '[]'::jsonb END
    ) AS r
    LEFT JOIN repository_commit_stats s
      ON s.repository_id = h.repository_id AND s.sha = r->>'sha'
    WHERE h.workspace_id = ANY(@workspace_ids::uuid[])
    ORDER BY h.workspace_id, h.repository_id, r->>'sha', h.updated_at DESC
)
SELECT workspace_id,
       count(*) FILTER (WHERE committed_at >= @since::timestamptz AND committed_at < @until::timestamptz)::bigint AS commits,
       COALESCE(SUM(additions) FILTER (WHERE committed_at >= @since::timestamptz AND committed_at < @until::timestamptz), 0)::bigint AS additions,
       COALESCE(SUM(deletions) FILTER (WHERE committed_at >= @since::timestamptz AND committed_at < @until::timestamptz), 0)::bigint AS deletions
FROM commits
GROUP BY 1;

-- name: ListCompanyWorkspaceModelUsage :many
-- Token and cost aggregates per workspace, provider and model, from the
-- hourly rollup. Feeds the model columns of the merged workspace detail
-- table; keeps the uncosted split so the client can price per model.
SELECT workspace_id,
       LOWER(provider)::text AS provider,
       model,
       COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
       COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
       COALESCE(SUM(cache_read_tokens), 0)::bigint AS cache_read_tokens,
       COALESCE(SUM(cache_write_tokens), 0)::bigint AS cache_write_tokens,
       COALESCE(SUM(cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
       COALESCE(SUM(COALESCE(uncosted_input_tokens, input_tokens)), 0)::bigint AS uncosted_input_tokens,
       COALESCE(SUM(COALESCE(uncosted_output_tokens, output_tokens)), 0)::bigint AS uncosted_output_tokens,
       COALESCE(SUM(COALESCE(uncosted_cache_read_tokens, cache_read_tokens)), 0)::bigint AS uncosted_cache_read_tokens,
       COALESCE(SUM(COALESCE(uncosted_cache_write_tokens, cache_write_tokens)), 0)::bigint AS uncosted_cache_write_tokens
FROM task_usage_hourly
WHERE workspace_id = ANY(@workspace_ids::uuid[])
  AND bucket_hour >= @since::timestamptz AND bucket_hour < @until::timestamptz
GROUP BY 1, 2, 3
ORDER BY 1, SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) DESC, 2, 3;

-- name: ListCompanyWorkspaceProjects :many
-- Non-archived projects per workspace with the task completion of the tasks
-- inside them. Active counts in-progress projects; completed counts projects in
-- the completed status. Issues/DoneIssues count every task linked to one of
-- the workspace's projects, with done following the workspace status catalog.
WITH projects AS (
    SELECT p.workspace_id, p.id, p.status
    FROM project p
    WHERE p.workspace_id = ANY(@workspace_ids::uuid[])
      AND p.archived_at IS NULL
), project_issues AS (
    SELECT pr.workspace_id,
           count(i.id)::bigint AS issues,
           count(i.id) FILTER (
               WHERE COALESCE(s.category,
                   CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'done'
           )::bigint AS done_issues
    FROM projects pr
    JOIN issue i ON i.project_id = pr.id AND i.workspace_id = pr.workspace_id
    LEFT JOIN issue_status s ON s.workspace_id = i.workspace_id AND s.key = i.status
    GROUP BY pr.workspace_id
)
SELECT pr.workspace_id,
       count(*)::bigint AS total,
       count(*) FILTER (WHERE pr.status = 'in_progress')::bigint AS active,
       count(*) FILTER (WHERE pr.status = 'completed')::bigint AS completed,
       COALESCE(pi.issues, 0)::bigint AS issues,
       COALESCE(pi.done_issues, 0)::bigint AS done_issues
FROM projects pr
LEFT JOIN project_issues pi ON pi.workspace_id = pr.workspace_id
GROUP BY pr.workspace_id, pi.issues, pi.done_issues;

-- name: ListCompanyWorkspaceMemberModelUsage :many
-- Token and cost aggregates per workspace, accountable member, provider and
-- model for the period. Read from task_usage directly because the hourly
-- rollup has no person dimension; the member is the run's accountable human
-- (falling back to its originator), the same attribution the workload view
-- uses. Unattributed runs keep an empty user_id.
SELECT a.workspace_id,
       COALESCE(t.accountable_user_id, t.originator_user_id) AS user_id,
       COALESCE(u.name, '')::text AS user_name,
       LOWER(tu.provider)::text AS provider,
       tu.model,
       COALESCE(SUM(tu.input_tokens), 0)::bigint AS input_tokens,
       COALESCE(SUM(tu.output_tokens), 0)::bigint AS output_tokens,
       COALESCE(SUM(tu.cache_read_tokens), 0)::bigint AS cache_read_tokens,
       COALESCE(SUM(tu.cache_write_tokens), 0)::bigint AS cache_write_tokens,
       COALESCE(SUM(tu.cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
       COALESCE(SUM(tu.input_tokens) FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_input_tokens,
       COALESCE(SUM(tu.output_tokens) FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_output_tokens,
       COALESCE(SUM(tu.cache_read_tokens) FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_cache_read_tokens,
       COALESCE(SUM(tu.cache_write_tokens) FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_cache_write_tokens
FROM task_usage tu
JOIN agent_task_queue t ON t.id = tu.task_id
JOIN agent a ON a.id = t.agent_id
LEFT JOIN "user" u ON u.id = COALESCE(t.accountable_user_id, t.originator_user_id)
WHERE a.workspace_id = ANY(@workspace_ids::uuid[])
  AND task_usage_hour_bucket(tu.created_at) >= @since::timestamptz
  AND task_usage_hour_bucket(tu.created_at) < @until::timestamptz
GROUP BY 1, 2, 3, 4, 5
ORDER BY 1, 2, 4, 5;

-- name: ListCompanyWorkspaceMemberTasks :many
-- Per workspace and accountable member: tasks created, still done at the
-- cutoff, completed in the period, priority-weighted contribution scores,
-- comments and finished agent runs. Mirrors the delivery board's member detail
-- attribution (requester first, then the human behind the task's first run or
-- origin task, then its member creator); only human members are listed.
WITH win AS (
    SELECT @since::timestamptz AS since, @until::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), roster AS MATERIALIZED (
    SELECT m.workspace_id, m.user_id, u.name, u.email
    FROM member m JOIN "user" u ON u.id = m.user_id
    WHERE m.workspace_id = ANY(@workspace_ids::uuid[]) AND u.kind = 'human'
), visible AS MATERIALIZED (
    SELECT i.id, i.workspace_id, i.status, i.priority, i.created_at,
           COALESCE(m.user_id, win.missing) AS user_id
    FROM issue i CROSS JOIN win
    LEFT JOIN roster m ON m.workspace_id = i.workspace_id AND m.user_id = COALESCE(
        i.requester_user_id,
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t WHERE t.issue_id = i.id
         ORDER BY t.created_at, t.id LIMIT 1),
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t
         WHERE t.id = i.origin_id AND i.origin_type IN ('agent_create', 'quick_create')),
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
    WHERE i.workspace_id = ANY(@workspace_ids::uuid[])
), catalog AS (
    SELECT workspace_id, key, category FROM issue_status
    WHERE workspace_id = ANY(@workspace_ids::uuid[])
), moves AS (
    SELECT a.workspace_id, a.issue_id, a.id, a.created_at, a.details->>'from' AS old_key, a.details->>'to' AS new_key
    FROM activity_log a CROSS JOIN win
    WHERE a.workspace_id = ANY(@workspace_ids::uuid[]) AND a.action = 'status_changed'
      AND a.created_at >= win.since
), history AS (
    SELECT e.workspace_id, e.issue_id,
        (array_agg(e.old_key ORDER BY e.created_at, e.id)
            FILTER (WHERE e.created_at >= win.until AND e.old_key <> ''))[1] AS at_cutoff,
        (array_agg(e.old_key ORDER BY e.created_at, e.id)
            FILTER (WHERE e.old_key <> ''))[1] AS initial_key,
        bool_or(e.created_at < win.until AND (e.new_key = 'done' OR new_status.category = 'done')
          AND NOT COALESCE(e.old_key = 'done' OR old_status.category = 'done', false)) AS completed
    FROM moves e CROSS JOIN win
    LEFT JOIN catalog new_status ON new_status.workspace_id = e.workspace_id AND new_status.key = e.new_key
    LEFT JOIN catalog old_status ON old_status.workspace_id = e.workspace_id AND old_status.key = e.old_key
    GROUP BY e.workspace_id, e.issue_id
), outcomes AS (
    SELECT i.workspace_id, i.user_id,
           CASE i.priority WHEN 'urgent' THEN 5 WHEN 'high' THEN 4 WHEN 'medium' THEN 3 WHEN 'low' THEN 2 ELSE 1 END AS weight,
           i.created_at >= win.since AS created,
           COALESCE(s.category, CASE COALESCE(h.at_cutoff, i.status)
               WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' ELSE 'open' END) AS state,
           COALESCE(h.completed, false) AS completed,
           (h.initial_key = 'done' OR initial.category = 'done') AS born_done
    FROM visible i CROSS JOIN win
    LEFT JOIN history h ON h.workspace_id = i.workspace_id AND h.issue_id = i.id
    LEFT JOIN catalog s ON s.workspace_id = i.workspace_id AND s.key = COALESCE(h.at_cutoff, i.status)
    LEFT JOIN catalog initial ON initial.workspace_id = i.workspace_id AND initial.key = h.initial_key
    WHERE i.user_id <> win.missing
      AND i.created_at < win.until AND (i.created_at >= win.since OR h.completed)
), issue_stats AS (
    SELECT o.workspace_id, o.user_id,
       count(*) FILTER (WHERE o.created)::bigint AS issues_created,
       count(*) FILTER (WHERE o.created AND o.state = 'done')::bigint AS issues_done,
       count(*) FILTER (WHERE o.completed OR (o.created AND (o.born_done OR o.state = 'done')))::bigint AS issues_completed,
       COALESCE(sum(o.weight) FILTER (WHERE o.created), 0)::bigint AS priority_score,
       COALESCE(sum(o.weight) FILTER (WHERE o.completed OR (o.created AND (o.born_done OR o.state = 'done'))), 0)::bigint AS priority_score_completed
    FROM outcomes o GROUP BY 1, 2
), comments AS (
    SELECT c.workspace_id, c.author_id AS user_id, count(*)::bigint AS comments
    FROM comment c
    JOIN roster m ON m.workspace_id = c.workspace_id AND m.user_id = c.author_id
    WHERE c.workspace_id = ANY(@workspace_ids::uuid[])
      AND c.author_type = 'member' AND c.deleted_at IS NULL
      AND c.created_at >= @since::timestamptz AND c.created_at < @until::timestamptz
    GROUP BY 1, 2
), runs AS (
    SELECT i.workspace_id, i.user_id,
       count(*)::bigint AS runs,
       count(*) FILTER (WHERE t.status = 'completed')::bigint AS runs_succeeded,
       count(*) FILTER (WHERE t.status = 'failed')::bigint AS runs_failed
    FROM agent_task_queue t
    JOIN visible i ON i.id = t.issue_id
    CROSS JOIN win
    WHERE t.created_at >= win.since AND t.created_at < win.until
      AND i.user_id <> win.missing
    GROUP BY 1, 2
)
SELECT r.workspace_id,
       r.user_id::text AS user_id,
       r.name::text AS user_name,
       r.email::text AS user_email,
       COALESCE(s.issues_created, 0)::bigint AS issues_created,
       COALESCE(s.issues_done, 0)::bigint AS issues_done,
       COALESCE(s.issues_completed, 0)::bigint AS issues_completed,
       COALESCE(s.priority_score, 0)::bigint AS priority_score,
       COALESCE(s.priority_score_completed, 0)::bigint AS priority_score_completed,
       COALESCE(c.comments, 0)::bigint AS comments,
       COALESCE(rn.runs, 0)::bigint AS runs,
       COALESCE(rn.runs_succeeded, 0)::bigint AS runs_succeeded,
       COALESCE(rn.runs_failed, 0)::bigint AS runs_failed
FROM roster r
LEFT JOIN issue_stats s ON s.workspace_id = r.workspace_id AND s.user_id = r.user_id
LEFT JOIN comments c ON c.workspace_id = r.workspace_id AND c.user_id = r.user_id
LEFT JOIN runs rn ON rn.workspace_id = r.workspace_id AND rn.user_id = r.user_id
ORDER BY r.workspace_id, r.name, r.user_id;

-- name: ListCompanyMemberIdentities :many
-- Human members' names and emails per workspace, for matching git authors in
-- the cached repository history to the person who wrote the commits.
SELECT m.workspace_id,
       m.user_id::text AS user_id,
       u.name::text AS name,
       u.email::text AS email
FROM member m JOIN "user" u ON u.id = m.user_id
WHERE m.workspace_id = ANY(@workspace_ids::uuid[]) AND u.kind = 'human';

-- name: ListCompanyWorkspaceMemberCode :many
-- Commit volume in the period per workspace, repository and git author, from
-- the cached repository history. Each commit is deduped on (workspace,
-- repository, sha) and its line counts fall back to the per-commit stats table
-- when the cached row omits them; the handler matches each author to a
-- workspace member the same way the delivery board does and folds repositories
-- together.
WITH commits AS (
    SELECT DISTINCT ON (h.workspace_id, h.repository_id, r->>'sha')
           h.workspace_id,
           h.repository_id,
           COALESCE(r->>'author', '')::text AS author,
           COALESCE((r->>'additions')::bigint, s.additions, 0) AS additions,
           COALESCE((r->>'deletions')::bigint, s.deletions, 0) AS deletions,
           NULLIF(r->>'committed_at', '')::timestamptz AS committed_at
    FROM repository_activity_history h
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(h.history->'Rows') = 'array' THEN h.history->'Rows' ELSE '[]'::jsonb END
    ) AS r
    LEFT JOIN repository_commit_stats s
      ON s.repository_id = h.repository_id AND s.sha = r->>'sha'
    WHERE h.workspace_id = ANY(@workspace_ids::uuid[])
    ORDER BY h.workspace_id, h.repository_id, r->>'sha', h.updated_at DESC
)
SELECT workspace_id,
       repository_id,
       author,
       count(*) FILTER (WHERE committed_at >= @since::timestamptz AND committed_at < @until::timestamptz)::bigint AS commits,
       COALESCE(sum(additions) FILTER (WHERE committed_at >= @since::timestamptz AND committed_at < @until::timestamptz), 0)::bigint AS additions,
       COALESCE(sum(deletions) FILTER (WHERE committed_at >= @since::timestamptz AND committed_at < @until::timestamptz), 0)::bigint AS deletions
FROM commits
GROUP BY 1, 2, 3;

-- name: ListCompanyWorkspaceProjectDetails :many
-- Per-project task progress for the workspace detail's project list. Only
-- non-archived projects; the task counts follow ListCompanyWorkspaceProjects.
-- Blocked tasks are those in a blocked status category, overdue tasks are
-- open tasks past their due date as of @today (the viewer's local date).
WITH projects AS (
    SELECT p.workspace_id, p.id, p.title, p.status, p.due_date,
           CASE
               WHEN p.lead_type = 'member' THEN COALESCE(u.name, '')
               WHEN p.lead_type = 'agent' THEN COALESCE(a.name, '')
               ELSE ''
           END::text AS lead_name
    FROM project p
    LEFT JOIN "user" u ON p.lead_type = 'member' AND u.id = p.lead_id
    LEFT JOIN agent a ON p.lead_type = 'agent' AND a.id = p.lead_id
    WHERE p.workspace_id = ANY(@workspace_ids::uuid[])
      AND p.archived_at IS NULL
), project_issues AS (
    SELECT pr.workspace_id, pr.id AS project_id,
           count(i.id)::bigint AS issues,
           count(i.id) FILTER (
               WHERE COALESCE(s.category,
                   CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'done'
           )::bigint AS done_issues,
           count(i.id) FILTER (
               WHERE COALESCE(s.category,
                   CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END) = 'blocked'
           )::bigint AS blocked_issues,
           count(i.id) FILTER (
               WHERE i.due_date IS NOT NULL AND i.due_date < @today::date
                 AND COALESCE(s.category,
                     CASE i.status WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' END)
                     NOT IN ('done', 'closed')
           )::bigint AS overdue_issues
    FROM projects pr
    JOIN issue i ON i.project_id = pr.id AND i.workspace_id = pr.workspace_id
    LEFT JOIN issue_status s ON s.workspace_id = i.workspace_id AND s.key = i.status
    GROUP BY pr.workspace_id, pr.id
)
SELECT pr.workspace_id,
       pr.id,
       pr.title,
       pr.status,
       pr.due_date,
       pr.lead_name,
       COALESCE(pi.issues, 0)::bigint AS issues,
       COALESCE(pi.done_issues, 0)::bigint AS done_issues,
       COALESCE(pi.blocked_issues, 0)::bigint AS blocked_issues,
       COALESCE(pi.overdue_issues, 0)::bigint AS overdue_issues
FROM projects pr
LEFT JOIN project_issues pi ON pi.workspace_id = pr.workspace_id AND pi.project_id = pr.id
ORDER BY pr.workspace_id, pr.status, pr.due_date NULLS LAST, pr.title, pr.id;

-- name: ListCompanyWorkspaceUsageDaily :many
-- Per workspace, day, provider and model token aggregates from the hourly
-- rollup for the workspace detail's usage trend. Days are cut in the viewer's
-- tz; @since/@until are UTC instants computed by the Go layer.
SELECT workspace_id,
       to_char(bucket_hour AT TIME ZONE @tz::text, 'YYYY-MM-DD')::text AS day,
       LOWER(provider)::text AS provider,
       model,
       COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
       COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
       COALESCE(SUM(cache_read_tokens), 0)::bigint AS cache_read_tokens,
       COALESCE(SUM(cache_write_tokens), 0)::bigint AS cache_write_tokens,
       COALESCE(SUM(cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
       COALESCE(SUM(COALESCE(uncosted_input_tokens, input_tokens)), 0)::bigint AS uncosted_input_tokens,
       COALESCE(SUM(COALESCE(uncosted_output_tokens, output_tokens)), 0)::bigint AS uncosted_output_tokens,
       COALESCE(SUM(COALESCE(uncosted_cache_read_tokens, cache_read_tokens)), 0)::bigint AS uncosted_cache_read_tokens,
       COALESCE(SUM(COALESCE(uncosted_cache_write_tokens, cache_write_tokens)), 0)::bigint AS uncosted_cache_write_tokens
FROM task_usage_hourly
WHERE workspace_id = ANY(@workspace_ids::uuid[])
  AND bucket_hour >= @since::timestamptz AND bucket_hour < @until::timestamptz
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2, 3, 4;

-- name: ListCompanyWorkspaceUsageByAgent :many
-- Per workspace, agent, provider and model token aggregates from the hourly
-- rollup for the workspace detail's by-agent consumption table. The agent
-- name is read from the agent row; a deleted agent keeps an empty name.
SELECT h.workspace_id,
       h.agent_id,
       COALESCE(a.name, '')::text AS agent_name,
       LOWER(h.provider)::text AS provider,
       h.model,
       COALESCE(SUM(h.input_tokens), 0)::bigint AS input_tokens,
       COALESCE(SUM(h.output_tokens), 0)::bigint AS output_tokens,
       COALESCE(SUM(h.cache_read_tokens), 0)::bigint AS cache_read_tokens,
       COALESCE(SUM(h.cache_write_tokens), 0)::bigint AS cache_write_tokens,
       COALESCE(SUM(h.cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
       COALESCE(SUM(COALESCE(h.uncosted_input_tokens, h.input_tokens)), 0)::bigint AS uncosted_input_tokens,
       COALESCE(SUM(COALESCE(h.uncosted_output_tokens, h.output_tokens)), 0)::bigint AS uncosted_output_tokens,
       COALESCE(SUM(COALESCE(h.uncosted_cache_read_tokens, h.cache_read_tokens)), 0)::bigint AS uncosted_cache_read_tokens,
       COALESCE(SUM(COALESCE(h.uncosted_cache_write_tokens, h.cache_write_tokens)), 0)::bigint AS uncosted_cache_write_tokens
FROM task_usage_hourly h
LEFT JOIN agent a ON a.id = h.agent_id
WHERE h.workspace_id = ANY(@workspace_ids::uuid[])
  AND h.bucket_hour >= @since::timestamptz AND h.bucket_hour < @until::timestamptz
GROUP BY 1, 2, 3, 4, 5
ORDER BY 1, 2, 4, 5;

-- name: ListCompanyWorkspaceUsageByProject :many
-- Per workspace, project, provider and model token aggregates from the hourly
-- rollup for the workspace detail's by-project consumption table. Usage
-- outside any project (chats, tasks without a project) keeps a NULL
-- project_id, which the client groups as "no project".
SELECT h.workspace_id,
       h.project_id,
       COALESCE(p.title, '')::text AS project_title,
       LOWER(h.provider)::text AS provider,
       h.model,
       COALESCE(SUM(h.input_tokens), 0)::bigint AS input_tokens,
       COALESCE(SUM(h.output_tokens), 0)::bigint AS output_tokens,
       COALESCE(SUM(h.cache_read_tokens), 0)::bigint AS cache_read_tokens,
       COALESCE(SUM(h.cache_write_tokens), 0)::bigint AS cache_write_tokens,
       COALESCE(SUM(h.cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
       COALESCE(SUM(COALESCE(h.uncosted_input_tokens, h.input_tokens)), 0)::bigint AS uncosted_input_tokens,
       COALESCE(SUM(COALESCE(h.uncosted_output_tokens, h.output_tokens)), 0)::bigint AS uncosted_output_tokens,
       COALESCE(SUM(COALESCE(h.uncosted_cache_read_tokens, h.cache_read_tokens)), 0)::bigint AS uncosted_cache_read_tokens,
       COALESCE(SUM(COALESCE(h.uncosted_cache_write_tokens, h.cache_write_tokens)), 0)::bigint AS uncosted_cache_write_tokens
FROM task_usage_hourly h
LEFT JOIN project p ON p.id = h.project_id AND p.workspace_id = h.workspace_id
WHERE h.workspace_id = ANY(@workspace_ids::uuid[])
  AND h.bucket_hour >= @since::timestamptz AND h.bucket_hour < @until::timestamptz
GROUP BY 1, 2, 3, 4, 5
ORDER BY 1, 2, 4, 5;
