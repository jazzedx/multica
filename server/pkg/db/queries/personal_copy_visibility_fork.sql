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
