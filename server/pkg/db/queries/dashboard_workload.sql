-- name: ListDashboardWorkload :many
-- One snapshot for the roster, its unassigned bucket and the project costs.
-- An all-zero key represents missing attribution inside the query only.
-- The roster holds people only: work by the workspace service account counts
-- as unattributed. A task belongs to its requester, else to the human behind
-- its first agent run (or the origin task that created it), else to its member
-- creator. Agent-created tasks stay with the person they were created for.
WITH win AS (
    SELECT @since::timestamptz AS since, @until::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), roster AS MATERIALIZED (
    SELECT m.id, m.user_id, u.name, u.avatar_url, m.role
    FROM member m JOIN "user" u ON u.id = m.user_id
    WHERE m.workspace_id = @workspace_id::uuid AND u.kind = 'human'
), visible AS MATERIALIZED (
    SELECT i.id, i.status, i.created_at, i.assignee_id, i.assignee_type,
           COALESCE(m.user_id, win.missing) AS user_id,
           COALESCE(i.project_id, win.missing) AS project_id
    FROM issue i CROSS JOIN win
    LEFT JOIN roster m ON m.user_id = COALESCE(
        i.requester_user_id,
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t WHERE t.issue_id = i.id
         ORDER BY t.created_at, t.id LIMIT 1),
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t
         WHERE t.id = i.origin_id AND i.origin_type IN ('agent_create', 'quick_create')),
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
    WHERE i.workspace_id = @workspace_id::uuid
      AND (sqlc.narg('project_id')::uuid IS NULL OR i.project_id = sqlc.narg('project_id')::uuid)
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
), catalog AS (
    SELECT key, category FROM issue_status WHERE workspace_id = @workspace_id::uuid
), moves AS (
    -- The first change after the cutoff gives us the state just before it.
    -- Initial creation in a done state may not generate a transition.
    SELECT a.issue_id, a.id, a.created_at, a.details->>'from' AS old_key, a.details->>'to' AS new_key
    FROM activity_log a CROSS JOIN win
    WHERE a.workspace_id = @workspace_id::uuid AND a.action = 'status_changed'
      AND a.created_at >= win.since
), history AS (
    SELECT e.issue_id,
        (array_agg(e.old_key ORDER BY e.created_at, e.id)
            FILTER (WHERE e.created_at >= win.until AND e.old_key <> ''))[1] AS at_cutoff,
        (array_agg(e.old_key ORDER BY e.created_at, e.id)
            FILTER (WHERE e.old_key <> ''))[1] AS initial_key,
        bool_or(e.created_at < win.until AND (e.new_key = 'done' OR new_status.category = 'done')
          AND NOT COALESCE(e.old_key = 'done' OR old_status.category = 'done', false)) AS completed,
        bool_or(e.created_at < win.until AND (e.old_key = 'done' OR old_status.category = 'done')
          AND NOT COALESCE(e.new_key = 'done' OR new_status.category = 'done', false)) AS reopened
    FROM moves e CROSS JOIN win
    LEFT JOIN catalog new_status ON new_status.key = e.new_key
    LEFT JOIN catalog old_status ON old_status.key = e.old_key
    GROUP BY e.issue_id
), outcomes AS (
    SELECT i.user_id, i.created_at >= win.since AS created,
           COALESCE(s.category, CASE COALESCE(h.at_cutoff, i.status)
               WHEN 'done' THEN 'done' WHEN 'cancelled' THEN 'closed' ELSE 'open' END) AS state,
           h.completed, h.reopened,
           (h.initial_key = 'done' OR initial.category = 'done') AS born_done
    FROM visible i CROSS JOIN win
    LEFT JOIN history h ON h.issue_id = i.id
    LEFT JOIN catalog s ON s.key = COALESCE(h.at_cutoff, i.status)
    LEFT JOIN catalog initial ON initial.key = h.initial_key
    WHERE i.created_at < win.until AND (i.created_at >= win.since OR h.completed OR h.reopened)
), per_issue AS (
    SELECT o.user_id,
           count(*) FILTER (WHERE o.created) AS created,
           count(*) FILTER (WHERE o.created AND o.state = 'done') AS done,
           count(*) FILTER (WHERE o.created AND o.state NOT IN ('done','closed')) AS active,
           count(*) FILTER (WHERE o.completed OR (o.created AND (o.born_done OR o.state = 'done'))) AS completed,
           count(*) FILTER (WHERE NOT o.created AND o.completed) AS carried,
           count(*) FILTER (WHERE o.reopened) AS reopened
    FROM outcomes o GROUP BY o.user_id
), assigned AS (
    SELECT i.assignee_id AS user_id, count(*) AS n
    FROM visible i CROSS JOIN win
    WHERE i.assignee_type = 'member' AND i.assignee_id IS NOT NULL
      AND i.created_at >= win.since AND i.created_at < win.until
    GROUP BY i.assignee_id
), comments AS (
    SELECT COALESCE(m.user_id, win.missing) AS user_id, count(*) AS n
    FROM comment c JOIN visible i ON i.id = c.issue_id CROSS JOIN win
    LEFT JOIN roster m ON m.user_id = c.author_id
    WHERE c.workspace_id = @workspace_id::uuid AND c.author_type = 'member'
      AND c.deleted_at IS NULL AND c.created_at >= win.since AND c.created_at < win.until
    GROUP BY 1
), decisions AS (
    SELECT i.user_id, count(*) FILTER (WHERE a.details->>'decision' = 'return') AS sent_back
    FROM activity_log a JOIN visible i ON i.id = a.issue_id CROSS JOIN win
    WHERE a.workspace_id = @workspace_id::uuid AND a.action = 'issue_reviewed'
      AND a.created_at >= win.since AND a.created_at < win.until
    GROUP BY i.user_id
), runs_window AS MATERIALIZED (
    -- Start dates count runs. Usage dates count spend, even for a run created
    -- last week. Keep tasks without a usage report visible in the run totals.
    SELECT i.user_id, i.project_id, t.id, t.agent_id, t.started_at, t.completed_at,
           t.created_at >= win.since AS in_window,
           CASE WHEN t.started_at >= win.until THEN 'queued'
                WHEN t.completed_at >= win.until THEN
                    CASE WHEN t.started_at < win.until THEN 'running' ELSE 'queued' END
                ELSE t.status END AS state
    FROM agent_task_queue t JOIN visible i ON i.id = t.issue_id CROSS JOIN win
    WHERE t.created_at < win.until
      AND NOT (COALESCE(t.agent_id, win.missing) = ANY(sqlc.arg('hidden_agent_ids')::uuid[]))
      AND (t.created_at >= win.since OR EXISTS (
          SELECT 1 FROM task_usage uu WHERE uu.task_id = t.id AND uu.created_at >= win.since AND uu.created_at < win.until
      ))
), metered AS MATERIALIZED (
    SELECT u.task_id,
           sum(u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens)::bigint AS tokens,
           sum(u.cost_usd_ticks)::bigint AS cost, count(u.cost_usd_ticks) AS priced,
           count(*) FILTER (WHERE u.cost_usd_ticks IS NULL) AS unpriced,
           sum(u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_write_tokens)
                FILTER (WHERE u.cost_usd_ticks IS NULL) AS unpriced_tokens
    FROM task_usage u JOIN runs_window t ON t.id = u.task_id CROSS JOIN win
    WHERE u.created_at >= win.since AND u.created_at < win.until
    GROUP BY u.task_id
), runs AS (
    SELECT t.user_id, count(*) AS n,
        count(*) FILTER (WHERE t.state = 'failed') AS failed,
        count(*) FILTER (WHERE t.state = 'completed') AS succeeded,
        count(*) FILTER (WHERE t.state = 'cancelled') AS cancelled,
        count(*) FILTER (WHERE t.state IN ('queued','deferred','waiting_local_directory')) AS queued,
        count(*) FILTER (WHERE t.state IN ('dispatched','running')) AS running,
        count(DISTINCT t.agent_id) AS agents,
        count(*) FILTER (WHERE t.state IN ('failed','completed','cancelled') AND u.task_id IS NULL) AS unreported,
        count(*) FILTER (WHERE t.state IN ('failed','completed','cancelled') AND t.completed_at >= t.started_at) AS timed,
        sum(floor(EXTRACT(EPOCH FROM t.completed_at - t.started_at)))
            FILTER (WHERE t.state IN ('failed','completed','cancelled') AND t.completed_at >= t.started_at) AS seconds
    FROM runs_window t LEFT JOIN metered u ON u.task_id = t.id
    WHERE t.in_window
    GROUP BY t.user_id
), costs AS (
    SELECT COALESCE(t.user_id, t.project_id) AS subject_id,
           GROUPING(t.user_id) = 1 AS by_project,
           sum(u.tokens) AS tokens, sum(u.cost) AS cost, sum(u.priced) AS priced,
           sum(u.unpriced) AS unpriced, sum(u.unpriced_tokens) AS unpriced_tokens,
           sum(u.tokens) FILTER (WHERE t.state = 'failed') AS failed_tokens,
           sum(u.priced) FILTER (WHERE t.state = 'failed') AS failed_priced,
           sum(u.cost) FILTER (WHERE t.state = 'failed') AS failed_cost
    FROM metered u JOIN runs_window t ON t.id = u.task_id
    GROUP BY GROUPING SETS ((t.user_id), (t.project_id))
), links AS (
    SELECT i.user_id, 'github' AS host, g.id AS pr_id, g.additions, g.deletions
    FROM github_pull_request g
    JOIN issue_pull_request ipr ON ipr.pull_request_id = g.id
    JOIN visible i ON i.id = ipr.issue_id CROSS JOIN win
    WHERE g.workspace_id = @workspace_id::uuid AND g.merged_at >= win.since AND g.merged_at < win.until
    UNION ALL
    SELECT i.user_id, 'vcs', v.id, v.additions, v.deletions
    FROM vcs_pull_request v
    JOIN issue_vcs_pull_request ivr ON ivr.pull_request_id = v.id
    JOIN visible i ON i.id = ivr.issue_id CROSS JOIN win
    WHERE v.workspace_id = @workspace_id::uuid AND v.merged_at >= win.since AND v.merged_at < win.until
), changes AS (
    SELECT l.user_id, l.host, l.pr_id, max(l.additions) AS additions, max(l.deletions) AS deletions
    FROM links l
    GROUP BY GROUPING SETS ((l.user_id, l.host, l.pr_id), (l.host, l.pr_id))
), merged_prs AS (
    SELECT user_id, count(*) AS merged, sum(additions) AS additions, sum(deletions) AS deletions
    FROM changes GROUP BY user_id
), subjects AS (
    SELECT 'member'::text AS kind, m.id::text AS member_id, m.user_id AS subject_id, m.name, m.avatar_url, m.role
    FROM roster m
    UNION ALL
    SELECT 'unattributed', '', win.missing, '', NULL, '' FROM win
    UNION ALL
    SELECT 'project', '', co.subject_id, COALESCE(p.title,''), NULL, ''
    FROM costs co LEFT JOIN project p ON p.id = co.subject_id AND p.workspace_id = @workspace_id::uuid
    WHERE co.by_project
)
SELECT s.kind::text AS kind, s.member_id::text AS member_id, s.subject_id::uuid AS subject_id,
       s.name::text AS name, COALESCE(s.avatar_url,'')::text AS avatar_url, s.role::text AS role,
       COALESCE(pi.created,0)::bigint AS issues_created, COALESCE(pi.done,0)::bigint AS issues_done,
       COALESCE(pi.active,0)::bigint AS issues_active, COALESCE(pi.completed,0)::bigint AS issues_completed,
       COALESCE(pi.carried,0)::bigint AS issues_carried,
       COALESCE(pi.reopened,0)::bigint AS issues_reopened, COALESCE(d.sent_back,0)::bigint AS review_returns,
       COALESCE(a.n,0)::bigint AS issues_assigned, COALESCE(c.n,0)::bigint AS comments,
       COALESCE(r.n,0)::bigint AS runs, COALESCE(r.failed,0)::bigint AS runs_failed,
       COALESCE(r.succeeded,0)::bigint AS runs_succeeded, COALESCE(r.cancelled,0)::bigint AS runs_cancelled,
       COALESCE(r.queued,0)::bigint AS runs_queued, COALESCE(r.running,0)::bigint AS runs_running,
       COALESCE(r.timed,0)::bigint AS runs_timed, COALESCE(r.unreported,0)::bigint AS runs_unreported,
       COALESCE(r.agents,0)::bigint AS agents, COALESCE(r.seconds,0)::bigint AS run_seconds,
       COALESCE(u.tokens,0)::bigint AS tokens, COALESCE(u.cost,0)::bigint AS cost_usd_ticks,
       COALESCE(u.priced,0)::bigint AS priced_records, COALESCE(u.unpriced,0)::bigint AS unpriced_records,
       COALESCE(u.unpriced_tokens,0)::bigint AS unpriced_tokens, COALESCE(u.failed_tokens,0)::bigint AS failed_tokens,
       COALESCE(u.failed_cost,0)::bigint AS failed_cost_usd_ticks, COALESCE(u.failed_priced,0)::bigint AS failed_priced_records,
       COALESCE(p.merged,0)::bigint AS prs_merged, COALESCE(p.additions,0)::bigint AS additions,
       COALESCE(p.deletions,0)::bigint AS deletions, COALESCE(team.merged,0)::bigint AS team_merged,
       COALESCE(team.additions,0)::bigint AS team_additions, COALESCE(team.deletions,0)::bigint AS team_deletions
FROM subjects s
LEFT JOIN per_issue pi ON pi.user_id = s.subject_id AND s.kind <> 'project'
LEFT JOIN assigned a ON a.user_id = s.subject_id AND s.kind <> 'project'
LEFT JOIN comments c ON c.user_id = s.subject_id AND s.kind <> 'project'
LEFT JOIN decisions d ON d.user_id = s.subject_id AND s.kind <> 'project'
LEFT JOIN runs r ON r.user_id = s.subject_id AND s.kind <> 'project'
LEFT JOIN costs u ON u.subject_id = s.subject_id AND u.by_project = (s.kind = 'project')
LEFT JOIN merged_prs p ON p.user_id = s.subject_id AND s.kind <> 'project'
LEFT JOIN merged_prs team ON team.user_id IS NULL
ORDER BY COALESCE(u.tokens,0) DESC, COALESCE(pi.created,0) DESC, s.name ASC, s.subject_id;

-- name: ListDashboardWorkloadUsage :many
-- Per-(member, project, provider, model, failed) usage behind the roster and
-- the project costs. It mirrors ListDashboardWorkload's visibility,
-- attribution and window (same visible/runs_window CTEs) but keeps the
-- provider + model dimension and the priced/uncosted token split, so the
-- client can price every token with the same rate table and custom pricing
-- the usage board uses, instead of only counting provider-reported cost.
WITH win AS (
    SELECT @since::timestamptz AS since, @until::timestamptz AS until,
           '00000000-0000-0000-0000-000000000000'::uuid AS missing
), roster AS MATERIALIZED (
    SELECT m.id, m.user_id
    FROM member m JOIN "user" u ON u.id = m.user_id
    WHERE m.workspace_id = @workspace_id::uuid AND u.kind = 'human'
), visible AS MATERIALIZED (
    SELECT i.id,
           COALESCE(m.user_id, win.missing) AS user_id,
           COALESCE(i.project_id, win.missing) AS project_id
    FROM issue i CROSS JOIN win
    LEFT JOIN roster m ON m.user_id = COALESCE(
        i.requester_user_id,
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t WHERE t.issue_id = i.id
         ORDER BY t.created_at, t.id LIMIT 1),
        (SELECT COALESCE(t.accountable_user_id, t.originator_user_id)
         FROM agent_task_queue t
         WHERE t.id = i.origin_id AND i.origin_type IN ('agent_create', 'quick_create')),
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
    WHERE i.workspace_id = @workspace_id::uuid
      AND (sqlc.narg('project_id')::uuid IS NULL OR i.project_id = sqlc.narg('project_id')::uuid)
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR
           NOT (COALESCE(i.project_id, win.missing) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
), runs_window AS MATERIALIZED (
    SELECT i.user_id, i.project_id, t.id, t.started_at, t.completed_at,
           CASE WHEN t.started_at >= win.until THEN 'queued'
                WHEN t.completed_at >= win.until THEN
                    CASE WHEN t.started_at < win.until THEN 'running' ELSE 'queued' END
                ELSE t.status END AS state
    FROM agent_task_queue t JOIN visible i ON i.id = t.issue_id CROSS JOIN win
    WHERE t.created_at < win.until
      AND NOT (COALESCE(t.agent_id, win.missing) = ANY(sqlc.arg('hidden_agent_ids')::uuid[]))
      AND (t.created_at >= win.since OR EXISTS (
          SELECT 1 FROM task_usage uu WHERE uu.task_id = t.id AND uu.created_at >= win.since AND uu.created_at < win.until
      ))
)
SELECT
    t.user_id::text AS user_id,
    t.project_id::text AS project_id,
    LOWER(u.provider)::text AS provider,
    u.model::text AS model,
    (t.state = 'failed')::boolean AS failed,
    SUM(u.input_tokens)::bigint AS input_tokens,
    SUM(u.output_tokens)::bigint AS output_tokens,
    SUM(u.cache_read_tokens)::bigint AS cache_read_tokens,
    SUM(u.cache_write_tokens)::bigint AS cache_write_tokens,
    COALESCE(SUM(u.cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
    COALESCE(SUM(u.input_tokens) FILTER (WHERE u.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_input_tokens,
    COALESCE(SUM(u.output_tokens) FILTER (WHERE u.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_output_tokens,
    COALESCE(SUM(u.cache_read_tokens) FILTER (WHERE u.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_cache_read_tokens,
    COALESCE(SUM(u.cache_write_tokens) FILTER (WHERE u.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_cache_write_tokens,
    COUNT(*)::bigint AS records,
    COUNT(*) FILTER (WHERE u.cost_usd_ticks IS NULL)::bigint AS uncosted_records
FROM task_usage u
JOIN runs_window t ON t.id = u.task_id
CROSS JOIN win
WHERE u.created_at >= win.since AND u.created_at < win.until
GROUP BY t.user_id, t.project_id, LOWER(u.provider), u.model, (t.state = 'failed')
ORDER BY t.user_id, t.project_id, LOWER(u.provider), u.model, (t.state = 'failed');
