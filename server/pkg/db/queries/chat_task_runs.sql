-- name: ListTasksByChatSession :many
-- Every run a chat session produced, newest first: the chat counterpart of
-- ListTasksByIssue. Served by idx_agent_task_queue_chat_session.
SELECT * FROM agent_task_queue
WHERE chat_session_id = $1
ORDER BY created_at DESC;

-- name: ListChatSessionTaskUsage :many
-- Per-(task, provider, model) usage rows for every run of one chat session,
-- the chat counterpart of ListIssueTaskUsage. The model dimension stays on the
-- wire for the same reason: cost is priced client-side per model.
SELECT
    tu.task_id,
    tu.provider,
    tu.model,
    tu.input_tokens,
    tu.output_tokens,
    tu.cache_read_tokens,
    tu.cache_write_tokens,
    tu.cost_usd_ticks,
    tu.credits_micros
FROM task_usage tu
JOIN agent_task_queue atq ON atq.id = tu.task_id
WHERE atq.chat_session_id = $1
ORDER BY tu.task_id, tu.model;

-- name: ListChatCreatedIssues :many
-- Follow the creating run, including further work split off by an issue's
-- agent. Only traverse visible issues. UNION also terminates on a cycle.
WITH RECURSIVE created AS NOT MATERIALIZED (
    SELECT i.id, t.chat_session_id, t.issue_id AS source_id
    FROM agent_task_queue t
    JOIN agent a ON a.id = t.agent_id AND a.workspace_id = sqlc.arg(workspace_id)
    JOIN issue i ON i.origin_id = t.id AND i.origin_type IN ('agent_create', 'quick_create')
    WHERE i.workspace_id = sqlc.arg(workspace_id)
      AND i.creator_type = 'agent' AND i.creator_id = t.agent_id
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
), related(id) AS (
    SELECT c.id FROM created c WHERE c.chat_session_id = sqlc.arg(chat_session_id)::uuid
    UNION
    SELECT c.id FROM related r JOIN created c ON c.source_id = r.id
    WHERE c.chat_session_id IS NULL
)
SELECT i.id, i.number, i.title, i.status
FROM related r JOIN issue i ON i.id = r.id
WHERE i.workspace_id = sqlc.arg(workspace_id)
ORDER BY i.created_at DESC, i.id DESC;
