-- name: ListDashboardUsageByProject :many
-- Per-(project, provider, model) token aggregates from `task_usage_hourly`
-- for the workspace, in one pass instead of one usage-daily request per
-- project. project_id is NULL for usage outside any project (chats, issues
-- without a project), so the rows add up to the workspace usage total for the
-- same window. Same columns, cutoff and provider normalization as
-- ListDashboardUsageByAgent; @since is the exact N-day cutoff the Go layer
-- computed in the viewer's tz.
SELECT
    project_id,
    LOWER(provider)::text            AS provider,
    model,
    SUM(input_tokens)::bigint        AS input_tokens,
    SUM(output_tokens)::bigint       AS output_tokens,
    SUM(cache_read_tokens)::bigint   AS cache_read_tokens,
    SUM(cache_write_tokens)::bigint  AS cache_write_tokens,
    SUM(cost_usd_ticks)::bigint                                          AS cost_usd_ticks,
    SUM(COALESCE(uncosted_input_tokens, input_tokens))::bigint           AS uncosted_input_tokens,
    SUM(COALESCE(uncosted_output_tokens, output_tokens))::bigint         AS uncosted_output_tokens,
    SUM(COALESCE(uncosted_cache_read_tokens, cache_read_tokens))::bigint AS uncosted_cache_read_tokens,
    SUM(COALESCE(uncosted_cache_write_tokens, cache_write_tokens))::bigint AS uncosted_cache_write_tokens,
    SUM(task_count)::int             AS task_count
FROM task_usage_hourly
WHERE workspace_id = $1
  AND bucket_hour >= @since::timestamptz
GROUP BY project_id, LOWER(provider), model
ORDER BY project_id, LOWER(provider), model;

-- name: ListDashboardRunTimeByProject :many
-- Per-project run time and run counts: ListDashboardAgentRunTime grouped by
-- the run's issue project instead of the agent. project_id is NULL for runs
-- outside any project. Same terminal-run filter and completed_at cutoff.
SELECT
    i.project_id,
    COALESCE(
        SUM(EXTRACT(EPOCH FROM (atq.completed_at - atq.started_at)))::bigint,
        0
    )::bigint AS total_seconds,
    COUNT(*)::int AS task_count,
    COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM task_usage tu WHERE tu.task_id = atq.id
    ))::int AS metered_task_count,
    COUNT(*) FILTER (WHERE atq.status = 'failed')::int AS failed_count,
    COUNT(*) FILTER (WHERE atq.status = 'cancelled')::int AS cancelled_count
FROM agent_task_queue atq
JOIN agent a ON a.id = atq.agent_id
LEFT JOIN issue i ON i.id = atq.issue_id
WHERE a.workspace_id = $1
  AND atq.status IN ('completed', 'failed', 'cancelled')
  AND atq.started_at IS NOT NULL
  AND atq.completed_at IS NOT NULL
  AND atq.completed_at >= @since::timestamptz
GROUP BY i.project_id
ORDER BY i.project_id;
