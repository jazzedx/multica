-- name: CountRunningIssueRuns :many
-- Running issue work per agent on the given issues, by the same rule as
-- ListWorkspaceWorkingAgents with work_type 'issue'.
SELECT agent_id, COUNT(*)::int AS running
FROM agent_task_queue
WHERE agent_id = ANY(sqlc.arg(agent_ids)::uuid[])
  AND issue_id = ANY(sqlc.arg(issue_ids)::uuid[])
  AND status = 'running' AND chat_session_id IS NULL AND autopilot_run_id IS NULL
GROUP BY agent_id;

-- name: ListPersonalCopyIdentities :many
-- Every personal copy in the workspace, with only what any non-guest member may
-- know about it. Archived copies stay named: old issues still refer to them.
-- A copy without an avatar shows its shared agent's.
SELECT a.id, a.name, a.owner_id, a.definition_source_id,
       COALESCE(NULLIF(a.avatar_url, ''), source.avatar_url, '')::text AS avatar_url
FROM agent a
LEFT JOIN agent source ON source.id = a.definition_source_id AND source.workspace_id = a.workspace_id
WHERE a.workspace_id = sqlc.arg(workspace_id)
  AND a.definition_source_id IS NOT NULL AND a.kind = 'user'
ORDER BY a.name, a.id;

-- name: ListRunRuntimeOwners :many
SELECT id, owner_id FROM agent_runtime
WHERE id = ANY(sqlc.arg(runtime_ids)::uuid[]) AND owner_id IS NOT NULL;

-- name: StartCopyWithSourceToolDetails :one
-- A new personal copy starts with its shared agent's tool-detail setting. The
-- copy's owner may change it afterwards.
UPDATE agent
SET tool_details_visibility = source.tool_details_visibility
FROM agent source
WHERE agent.id = sqlc.arg(copy_id)
  AND source.id = agent.definition_source_id AND source.workspace_id = agent.workspace_id
RETURNING agent.tool_details_visibility;
