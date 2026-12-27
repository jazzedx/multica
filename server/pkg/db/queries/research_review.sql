-- Research workbench review state (MULT-267): one JSONB document per project
-- with a revision for optimistic-lock conflict detection. No foreign keys:
-- project delete and workspace teardown remove rows in application code.

-- name: GetProjectResearchReview :one
SELECT * FROM project_research_review
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND project_id = sqlc.arg('project_id')::uuid;

-- name: GetProjectResearchReviewForUpdate :one
SELECT * FROM project_research_review
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND project_id = sqlc.arg('project_id')::uuid
FOR UPDATE;

-- name: InsertProjectResearchReview :one
INSERT INTO project_research_review (
    workspace_id, project_id, revision, state, updated_by_type, updated_by_id
) VALUES (
    sqlc.arg('workspace_id')::uuid,
    sqlc.arg('project_id')::uuid,
    1,
    sqlc.arg('state')::jsonb,
    sqlc.arg('updated_by_type')::text,
    sqlc.arg('updated_by_id')::uuid
)
ON CONFLICT (workspace_id, project_id) DO NOTHING
RETURNING *;

-- name: UpdateProjectResearchReview :one
UPDATE project_research_review
SET revision = revision + 1,
    state = sqlc.arg('state')::jsonb,
    updated_by_type = sqlc.arg('updated_by_type')::text,
    updated_by_id = sqlc.arg('updated_by_id')::uuid,
    updated_at = now()
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND project_id = sqlc.arg('project_id')::uuid
  AND revision = sqlc.arg('revision')::bigint
RETURNING *;

-- name: DeleteProjectResearchReviewByProject :exec
DELETE FROM project_research_review
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
  AND project_id = sqlc.arg('project_id')::uuid;
