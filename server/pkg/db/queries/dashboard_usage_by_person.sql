-- name: ListDashboardUsageByPerson :many
-- Per-(accountable member, provider, model) token aggregates for the usage
-- board's by-person breakdown. task_usage_hourly has no person dimension, so
-- this reads task_usage itself with the same joins, hour bucket and cost split
-- as ListDashboardUsageBySource, so the people add up to the workspace totals
-- of the rollup-backed endpoints. The member is the run's accountable human
-- (falling back to its originator, the same attribution the platform board's
-- by-person view uses); unattributed runs keep an empty user_id.
SELECT
    COALESCE(COALESCE(atq.accountable_user_id, atq.originator_user_id)::text, '')::text AS user_id,
    COALESCE(u.name, '')::text AS user_name,
    LOWER(tu.provider)::text   AS provider,
    tu.model,
    SUM(tu.input_tokens)::bigint       AS input_tokens,
    SUM(tu.output_tokens)::bigint      AS output_tokens,
    SUM(tu.cache_read_tokens)::bigint  AS cache_read_tokens,
    SUM(tu.cache_write_tokens)::bigint AS cache_write_tokens,
    COALESCE(SUM(tu.cost_usd_ticks), 0)::bigint AS cost_usd_ticks,
    COALESCE(SUM(tu.input_tokens)       FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_input_tokens,
    COALESCE(SUM(tu.output_tokens)      FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_output_tokens,
    COALESCE(SUM(tu.cache_read_tokens)  FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_cache_read_tokens,
    COALESCE(SUM(tu.cache_write_tokens) FILTER (WHERE tu.cost_usd_ticks IS NULL), 0)::bigint AS uncosted_cache_write_tokens
FROM task_usage tu
JOIN agent_task_queue atq ON atq.id = tu.task_id
JOIN agent a ON a.id = atq.agent_id
LEFT JOIN issue i ON i.id = atq.issue_id
LEFT JOIN "user" u ON u.id = COALESCE(atq.accountable_user_id, atq.originator_user_id)
WHERE a.workspace_id = $1
  AND tu.created_at >= @since::timestamptz
  AND task_usage_hour_bucket(tu.created_at) >= @since::timestamptz
  AND (sqlc.narg('project_id')::uuid IS NULL OR i.project_id = sqlc.narg('project_id'))
GROUP BY 1, 2, 3, 4
ORDER BY 1, 3, 4;

-- name: ListDashboardRunTimeByPerson :many
-- Per-person run time and run counts for the usage board's by-person
-- breakdown. Same terminal-run filter, completed_at cutoff and per-person
-- attribution as ListDashboardUsageByPerson.
SELECT
    COALESCE(COALESCE(atq.accountable_user_id, atq.originator_user_id)::text, '')::text AS user_id,
    COALESCE(u.name, '')::text AS user_name,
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
LEFT JOIN "user" u ON u.id = COALESCE(atq.accountable_user_id, atq.originator_user_id)
WHERE a.workspace_id = $1
  AND atq.status IN ('completed', 'failed', 'cancelled')
  AND atq.started_at IS NOT NULL
  AND atq.completed_at IS NOT NULL
  AND atq.completed_at >= @since::timestamptz
  AND (sqlc.narg('project_id')::uuid IS NULL OR i.project_id = sqlc.narg('project_id'))
GROUP BY 1, 2
ORDER BY 1;
