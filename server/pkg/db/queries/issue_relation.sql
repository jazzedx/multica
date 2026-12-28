-- name: CreateIssueRelation :one
INSERT INTO issue_relation_link (
    workspace_id, issue_id, target_issue_id, relation_type, reason, source,
    created_by_type, created_by_id, id
) VALUES (
    sqlc.arg('workspace_id'), sqlc.arg('issue_id'), sqlc.arg('target_issue_id'),
    sqlc.arg('relation_type'), sqlc.arg('reason'), sqlc.arg('source'),
    sqlc.arg('created_by_type'), sqlc.arg('created_by_id'),
    COALESCE(sqlc.narg('id')::uuid, gen_random_uuid())
)
RETURNING *;

-- name: ListIssueRelationsByIssue :many
SELECT r.id, r.workspace_id, r.issue_id, r.target_issue_id, r.relation_type,
       r.reason, r.source, r.created_by_type, r.created_by_id, r.created_at, r.updated_at,
       i.number, i.title, i.status, i.project_id, i.assignee_type, i.assignee_id, i.updated_at AS target_updated_at,
       COALESCE(p.title, '')::text AS project_title
FROM issue_relation_link r
JOIN issue i ON i.id = r.target_issue_id AND i.workspace_id = r.workspace_id
LEFT JOIN project p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
WHERE r.workspace_id = sqlc.arg('workspace_id')
  AND r.issue_id = sqlc.arg('issue_id')
ORDER BY r.created_at ASC, r.id ASC;

-- name: GetIssueRelation :one
SELECT * FROM issue_relation_link
WHERE workspace_id = sqlc.arg('workspace_id') AND issue_id = sqlc.arg('issue_id') AND id = sqlc.arg('id');

-- name: DeleteIssueRelation :exec
DELETE FROM issue_relation_link
WHERE workspace_id = sqlc.arg('workspace_id') AND issue_id = sqlc.arg('issue_id') AND id = sqlc.arg('id');

-- name: DeleteIssueRelationsForIssue :exec
DELETE FROM issue_relation_link
WHERE workspace_id = sqlc.arg('workspace_id')
  AND (issue_id = sqlc.arg('issue_id') OR target_issue_id = sqlc.arg('issue_id'));

-- name: HasIssueRelation :one
SELECT EXISTS(
    SELECT 1 FROM issue_relation_link
    WHERE workspace_id = sqlc.arg('workspace_id')
      AND issue_id = sqlc.arg('issue_id')
      AND target_issue_id = sqlc.arg('target_issue_id')
      AND relation_type = sqlc.arg('relation_type')
)::boolean AS exists;

-- name: ListIssueRelationCandidatesByProject :many
-- Same-project active issues, most recently updated first.
SELECT i.id, i.number, i.title, i.status, i.project_id, i.assignee_type, i.assignee_id,
       i.updated_at, LEFT(COALESCE(i.description, ''), 300)::text AS description_excerpt,
       COALESCE(p.title, '')::text AS project_title
FROM issue i
LEFT JOIN project p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
WHERE i.workspace_id = sqlc.arg('workspace_id')
  AND i.project_id = sqlc.arg('project_id')
  AND i.id <> COALESCE(sqlc.narg('exclude_issue_id'), '00000000-0000-0000-0000-000000000000'::uuid)
  AND NOT (i.status IN ('done','cancelled') OR EXISTS(
      SELECT 1 FROM issue_status s WHERE s.workspace_id = i.workspace_id AND s.key = i.status AND s.category IN ('done','closed')))
ORDER BY i.updated_at DESC, i.id
LIMIT 20;

-- name: ListIssueRelationCandidatesByKeyword :many
-- Keyword hits over title and description, most recently updated first.
SELECT i.id, i.number, i.title, i.status, i.project_id, i.assignee_type, i.assignee_id,
       i.updated_at, LEFT(COALESCE(i.description, ''), 300)::text AS description_excerpt,
       COALESCE(p.title, '')::text AS project_title
FROM issue i
LEFT JOIN project p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
WHERE i.workspace_id = sqlc.arg('workspace_id')
  AND i.id <> COALESCE(sqlc.narg('exclude_issue_id'), '00000000-0000-0000-0000-000000000000'::uuid)
  AND NOT (i.status IN ('done','cancelled') OR EXISTS(
      SELECT 1 FROM issue_status s WHERE s.workspace_id = i.workspace_id AND s.key = i.status AND s.category IN ('done','closed')))
  AND (
    i.title ILIKE ANY(sqlc.arg('patterns')::text[])
    OR COALESCE(i.description, '') ILIKE ANY(sqlc.arg('patterns')::text[])
  )
ORDER BY i.updated_at DESC, i.id
LIMIT 20;

-- name: ListIssueRelationCandidatesByParent :many
-- Siblings under the same parent and the parent itself.
SELECT i.id, i.number, i.title, i.status, i.project_id, i.assignee_type, i.assignee_id,
       i.updated_at, LEFT(COALESCE(i.description, ''), 300)::text AS description_excerpt,
       COALESCE(p.title, '')::text AS project_title
FROM issue i
LEFT JOIN project p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
WHERE i.workspace_id = sqlc.arg('workspace_id')
  AND i.id <> COALESCE(sqlc.narg('exclude_issue_id'), '00000000-0000-0000-0000-000000000000'::uuid)
  AND NOT (i.status IN ('done','cancelled') OR EXISTS(
      SELECT 1 FROM issue_status s WHERE s.workspace_id = i.workspace_id AND s.key = i.status AND s.category IN ('done','closed')))
  AND (i.parent_issue_id = sqlc.arg('parent_issue_id') OR i.id = sqlc.arg('parent_issue_id'))
ORDER BY i.updated_at DESC, i.id
LIMIT 20;

-- name: ListIssueRelationActorNames :many
SELECT 'member'::text AS actor_type, id, name FROM "user"
WHERE id = ANY(sqlc.arg(user_ids)::uuid[])
UNION ALL
SELECT 'agent'::text AS actor_type, id, name FROM agent
WHERE workspace_id = sqlc.arg(workspace_id) AND id = ANY(sqlc.arg(agent_ids)::uuid[]);

-- name: ClearIssueParentIfMatches :exec
UPDATE issue
SET parent_issue_id = NULL,
    revision = revision + 1,
    updated_at = now()
WHERE workspace_id = sqlc.arg('workspace_id')
  AND id = sqlc.arg('issue_id')
  AND parent_issue_id = sqlc.arg('parent_issue_id');
