-- name: ListIssueSharedCopyNames :many
-- Only the sharer gets this extra display label. Callers supply the actors
-- already present in visible issue rows, never IDs from mentions or input.
SELECT a.id, a.name
FROM agent a
JOIN agent source ON source.id = a.definition_source_id AND source.workspace_id = a.workspace_id
JOIN member viewer ON viewer.workspace_id = source.workspace_id AND viewer.user_id = source.owner_id
WHERE a.workspace_id = sqlc.arg(workspace_id)
  AND a.id = ANY(sqlc.arg(agent_ids)::uuid[])
  AND a.kind = 'user' AND source.kind = 'user'
  AND source.owner_id = sqlc.arg(viewer_id)
  AND source.share_definition AND source.permission_mode = 'public_to'
  AND source.archived_at IS NULL AND viewer.role <> 'guest';
