-- Project-scoped task order: pinning and manual ordering inside one project.
-- Rows are cleaned up by application code when an issue is deleted, leaves
-- its project, or the project is deleted.

-- name: DeleteProjectIssueOrdersByIssue :exec
DELETE FROM project_issue_order WHERE issue_id = sqlc.arg('issue_id')::uuid;

-- name: DeleteProjectIssueOrdersByIssueExceptProject :exec
DELETE FROM project_issue_order
WHERE issue_id = sqlc.arg('issue_id')::uuid
  AND project_id <> sqlc.arg('project_id')::uuid;

-- name: DeleteProjectIssueOrdersByProject :exec
DELETE FROM project_issue_order WHERE project_id = sqlc.arg('project_id')::uuid;
