-- name: ListAgentDirectUseShareBlockers :many
-- More places that run the agent for people other than its owner, next to
-- ListAgentDefinitionShareBlockers: quick actions offered to the whole
-- workspace, on the agent or on a squad it leads, and chat bots connected to
-- it. A bot has no name of its own, so its channel type stands in.
SELECT 'quick_action'::text AS kind, qa.id, qa.name
FROM quick_action qa
WHERE qa.workspace_id = sqlc.arg(workspace_id) AND qa.visibility = 'public' AND qa.status = 'active'
  AND ((qa.assignee_type = 'agent' AND qa.assignee_id = sqlc.arg(agent_id))
    OR (qa.assignee_type = 'squad' AND EXISTS (
        SELECT 1 FROM squad s WHERE s.id = qa.assignee_id AND s.workspace_id = qa.workspace_id
          AND s.leader_id = sqlc.arg(agent_id) AND s.archived_at IS NULL
    )))
UNION ALL
SELECT 'channel'::text AS kind, ci.id, ci.channel_type AS name
FROM channel_installation ci
WHERE ci.workspace_id = sqlc.arg(workspace_id) AND ci.agent_id = sqlc.arg(agent_id) AND ci.status <> 'revoked'
ORDER BY kind, name;

-- name: WakeupPastDeadline :one
SELECT (enabled AND expires_at IS NOT NULL AND expires_at <= now())::bool FROM issue_wakeup WHERE id = sqlc.arg(id);

-- name: ListEnabledWakeupsOnPersonalCopies :many
-- The listed wakeups that are on and run a member's personal copy.
SELECT w.id, w.created_by, sqlc.embed(a)
FROM issue_wakeup w JOIN agent a ON a.id = w.agent_id AND a.workspace_id = w.workspace_id
WHERE w.workspace_id = sqlc.arg(workspace_id) AND w.id = ANY(sqlc.arg(ids)::uuid[])
  AND w.enabled AND w.system_rule IS NULL AND a.definition_source_id IS NOT NULL;
