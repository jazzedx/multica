-- name: ListDocs :many
SELECT id, workspace_id, folder_id, title, position, revision, version_count,
created_by_type, created_by_id, updated_by_type, updated_by_id, created_at, updated_at
FROM doc WHERE workspace_id = $1 ORDER BY position ASC NULLS LAST, lower(title), created_at;
