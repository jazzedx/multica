-- name: GetRepositoryWatchChannels :one
SELECT w.email, w.lark, w.branches, w.updated_at
FROM repository_watch w
JOIN member m ON m.id = w.member_id AND m.workspace_id = w.workspace_id
WHERE w.workspace_id = $1 AND w.repository_id = $2 AND m.user_id = $3
  AND m.role IN ('member', 'owner', 'admin')
  AND (w.preference = 'on' OR (w.preference = 'auto' AND w.is_owner));
