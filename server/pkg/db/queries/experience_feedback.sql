-- name: IncrementExperienceFeedbackCounter :one
INSERT INTO experience_feedback_counter (workspace_id, type_key, counter)
VALUES ($1, $2, 1)
ON CONFLICT (workspace_id, type_key)
DO UPDATE SET counter = experience_feedback_counter.counter + 1
RETURNING counter;

-- name: CreateExperienceFeedback :one
INSERT INTO experience_feedback (
    workspace_id, type_key, number, title, body, scene_key, status, reporter_user_id,
    submitted_by_type, submitted_by_id, source_workspace_id
) VALUES (
    $1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10
)
RETURNING *;

-- name: GetExperienceFeedbackByID :one
SELECT *
FROM experience_feedback
WHERE workspace_id = $1 AND id = $2;

-- name: ListExperienceFeedbackByLegacyAttachment :many
SELECT *
FROM experience_feedback
WHERE workspace_id = $1
  AND source_workspace_id = $2
  AND reporter_user_id = $3
  AND body LIKE '%' || sqlc.arg(attachment_path) || '%'
ORDER BY created_at DESC
LIMIT 2;

-- name: GetExperienceFeedbackByTypeNumber :one
SELECT *
FROM experience_feedback
WHERE workspace_id = $1 AND type_key = $2 AND number = $3;

-- name: UpdateExperienceFeedbackStatus :one
UPDATE experience_feedback
SET status = $3,
    updated_at = now()
WHERE workspace_id = $1 AND id = $2
RETURNING *;

-- name: UpdateExperienceFeedbackHandler :one
UPDATE experience_feedback
SET handler_type = $3,
    handler_id = $4,
    updated_at = now()
WHERE workspace_id = $1 AND id = $2
RETURNING *;

-- name: UpdateExperienceFeedbackAccepted :one
UPDATE experience_feedback
SET status = 'accepted',
    handler_type = $3,
    handler_id = $4,
    updated_at = now()
WHERE workspace_id = $1 AND id = $2 AND status = 'pending'
RETURNING *;

-- name: ListExperienceFeedback :many
SELECT *
FROM experience_feedback ef
WHERE ef.workspace_id = sqlc.arg(workspace_id)
  AND (sqlc.narg(type_key)::text IS NULL OR COALESCE(ef.type_override, ef.type_key) = sqlc.narg(type_key))
  AND (sqlc.narg(scene_key)::text IS NULL OR ef.scene_key = sqlc.narg(scene_key))
  AND (sqlc.narg(source_workspace_id)::uuid IS NULL OR ef.source_workspace_id = sqlc.narg(source_workspace_id))
  AND (
    sqlc.narg(visible_workspace_id)::uuid IS NULL
    OR ef.source_workspace_id = sqlc.narg(visible_workspace_id)
    OR ef.reporter_user_id = sqlc.narg(visible_user_id)
  )
  AND (
    cardinality(sqlc.narg(type_keys)::text[]) = 0
    OR COALESCE(ef.type_override, ef.type_key) = ANY (sqlc.narg(type_keys)::text[])
  )
  AND (
    cardinality(sqlc.narg(submitter_ids)::uuid[]) = 0
    OR ef.reporter_user_id = ANY (sqlc.narg(submitter_ids)::uuid[])
  )
  AND (
    (cardinality(sqlc.narg(assignee_ids)::uuid[]) = 0 AND NOT sqlc.arg(include_unassigned)::bool)
    -- A non-hub viewer must not infer hidden issue assignees from filter results.
    OR CASE WHEN sqlc.narg(visible_workspace_id)::uuid IS NOT NULL AND ef.linked_issue_id IS NOT NULL
         THEN sqlc.arg(include_unassigned)::bool
         ELSE ef.handler_id = ANY (sqlc.narg(assignee_ids)::uuid[])
              OR (sqlc.arg(include_unassigned)::bool AND ef.handler_id IS NULL)
       END
  )
  AND (
    cardinality(sqlc.narg(status_in)::text[]) = 0
    OR ef.status = ANY (sqlc.narg(status_in)::text[])
  )
  -- Linked-task status is its own filter (the 关联任务号 column header); it
  -- never narrows the worksheet-status or other attribute filters.
  AND (
    cardinality(sqlc.narg(linked_issue_statuses)::text[]) = 0
    OR id IN (
      SELECT f.id
      FROM experience_feedback f
      JOIN issue i ON i.workspace_id = f.workspace_id
        AND (i.id = f.linked_issue_id OR i.id = ANY (f.additional_issue_ids))
      WHERE f.workspace_id = sqlc.arg(workspace_id)
        AND i.status = ANY (sqlc.narg(linked_issue_statuses)::text[])
        AND (
          sqlc.narg(visible_workspace_id)::uuid IS NULL
          OR i.project_id IS NULL
          OR EXISTS (
            SELECT 1 FROM project p
            WHERE p.id = i.project_id
              AND p.workspace_id = i.workspace_id
              AND p.visibility = 'workspace'
          )
        )
    )
  )
  -- One linked task, primary or additional: the issue page's feedback row.
  -- Like the linked-status filter, a non-hub viewer cannot probe an issue
  -- in a private project through it.
  AND (
    sqlc.narg(linked_issue_id)::uuid IS NULL
    OR (
      (ef.linked_issue_id = sqlc.narg(linked_issue_id)::uuid
       OR ef.additional_issue_ids @> ARRAY[sqlc.narg(linked_issue_id)::uuid])
      AND (
        sqlc.narg(visible_workspace_id)::uuid IS NULL
        OR EXISTS (
          SELECT 1 FROM issue i
          WHERE i.id = sqlc.narg(linked_issue_id)::uuid
            AND i.workspace_id = ef.workspace_id
            AND (
              i.project_id IS NULL
              OR EXISTS (
                SELECT 1 FROM project p
                WHERE p.id = i.project_id
                  AND p.workspace_id = i.workspace_id
                  AND p.visibility = 'workspace'
              )
            )
        )
      )
    )
  )
  AND (
    sqlc.narg(created_from)::timestamptz IS NULL
    OR ef.created_at >= sqlc.narg(created_from)::timestamptz
  )
  AND (
    sqlc.narg(created_to)::timestamptz IS NULL
    OR ef.created_at < sqlc.narg(created_to)::timestamptz
  )
  AND (
    sqlc.narg(search_query)::text IS NULL
    OR (sqlc.arg(search_in)::text IN ('title', 'all') AND ef.title ILIKE sqlc.narg(search_query))
    OR (sqlc.arg(search_in)::text IN ('body', 'all') AND ef.body ILIKE sqlc.narg(search_query))
  )
ORDER BY
  CASE WHEN sqlc.arg(sort_field)::text = 'display_id' AND sqlc.arg(sort_dir)::text = 'asc'
    THEN (CASE ef.type_key WHEN 'problem' THEN 'VERT-BUG' WHEN 'optimization' THEN 'VERT-IMPROVE' WHEN 'requirement' THEN 'VERT-FEAT' ELSE ef.type_key END) || '-' || lpad(ef.number::text, 10, '0') END ASC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'display_id' AND sqlc.arg(sort_dir)::text = 'desc'
    THEN (CASE ef.type_key WHEN 'problem' THEN 'VERT-BUG' WHEN 'optimization' THEN 'VERT-IMPROVE' WHEN 'requirement' THEN 'VERT-FEAT' ELSE ef.type_key END) || '-' || lpad(ef.number::text, 10, '0') END DESC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'type_key' AND sqlc.arg(sort_dir)::text = 'asc' THEN COALESCE(ef.type_override, ef.type_key) END ASC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'type_key' AND sqlc.arg(sort_dir)::text = 'desc' THEN COALESCE(ef.type_override, ef.type_key) END DESC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'title' AND sqlc.arg(sort_dir)::text = 'asc' THEN lower(ef.title) END ASC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'title' AND sqlc.arg(sort_dir)::text = 'desc' THEN lower(ef.title) END DESC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'status' AND sqlc.arg(sort_dir)::text = 'asc' THEN
    CASE ef.status WHEN 'pending' THEN 1 WHEN 'accepted' THEN 2 WHEN 'in_progress' THEN 3 WHEN 'awaiting_verification' THEN 4 WHEN 'closed' THEN 5 WHEN 'declined' THEN 6 ELSE 99 END
  END ASC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'status' AND sqlc.arg(sort_dir)::text = 'desc' THEN
    CASE ef.status WHEN 'pending' THEN 1 WHEN 'accepted' THEN 2 WHEN 'in_progress' THEN 3 WHEN 'awaiting_verification' THEN 4 WHEN 'closed' THEN 5 WHEN 'declined' THEN 6 ELSE 99 END
  END DESC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'created_at' AND sqlc.arg(sort_dir)::text = 'asc' THEN ef.created_at END ASC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'created_at' AND sqlc.arg(sort_dir)::text = 'desc' THEN ef.created_at END DESC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'updated_at' AND sqlc.arg(sort_dir)::text = 'asc' THEN ef.updated_at END ASC NULLS LAST,
  CASE WHEN sqlc.arg(sort_field)::text = 'updated_at' AND sqlc.arg(sort_dir)::text = 'desc' THEN ef.updated_at END DESC NULLS LAST,
  ef.created_at DESC,
  ef.id DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: ListExperienceFeedbackWorkflowOrder :many
SELECT *
FROM experience_feedback ef
WHERE ef.workspace_id = sqlc.arg(workspace_id)
  AND (sqlc.narg(type_key)::text IS NULL OR COALESCE(ef.type_override, ef.type_key) = sqlc.narg(type_key))
  AND (sqlc.narg(scene_key)::text IS NULL OR ef.scene_key = sqlc.narg(scene_key))
  AND (sqlc.narg(source_workspace_id)::uuid IS NULL OR ef.source_workspace_id = sqlc.narg(source_workspace_id))
  AND (
    sqlc.narg(visible_workspace_id)::uuid IS NULL
    OR ef.source_workspace_id = sqlc.narg(visible_workspace_id)
    OR ef.reporter_user_id = sqlc.narg(visible_user_id)
  )
  AND (
    cardinality(sqlc.narg(type_keys)::text[]) = 0
    OR COALESCE(ef.type_override, ef.type_key) = ANY (sqlc.narg(type_keys)::text[])
  )
  AND (
    cardinality(sqlc.narg(submitter_ids)::uuid[]) = 0
    OR ef.reporter_user_id = ANY (sqlc.narg(submitter_ids)::uuid[])
  )
  AND (
    (cardinality(sqlc.narg(assignee_ids)::uuid[]) = 0 AND NOT sqlc.arg(include_unassigned)::bool)
    -- A non-hub viewer must not infer hidden issue assignees from filter results.
    OR CASE WHEN sqlc.narg(visible_workspace_id)::uuid IS NOT NULL AND ef.linked_issue_id IS NOT NULL
         THEN sqlc.arg(include_unassigned)::bool
         ELSE ef.handler_id = ANY (sqlc.narg(assignee_ids)::uuid[])
              OR (sqlc.arg(include_unassigned)::bool AND ef.handler_id IS NULL)
       END
  )
  AND (
    cardinality(sqlc.narg(status_in)::text[]) = 0
    OR ef.status = ANY (sqlc.narg(status_in)::text[])
  )
  -- Linked-task status is its own filter (the 关联任务号 column header); it
  -- never narrows the worksheet-status or other attribute filters.
  AND (
    cardinality(sqlc.narg(linked_issue_statuses)::text[]) = 0
    OR id IN (
      SELECT f.id
      FROM experience_feedback f
      JOIN issue i ON i.workspace_id = f.workspace_id
        AND (i.id = f.linked_issue_id OR i.id = ANY (f.additional_issue_ids))
      WHERE f.workspace_id = sqlc.arg(workspace_id)
        AND i.status = ANY (sqlc.narg(linked_issue_statuses)::text[])
        AND (
          sqlc.narg(visible_workspace_id)::uuid IS NULL
          OR i.project_id IS NULL
          OR EXISTS (
            SELECT 1 FROM project p
            WHERE p.id = i.project_id
              AND p.workspace_id = i.workspace_id
              AND p.visibility = 'workspace'
          )
        )
    )
  )
  -- One linked task, primary or additional: the issue page's feedback row.
  -- Like the linked-status filter, a non-hub viewer cannot probe an issue
  -- in a private project through it.
  AND (
    sqlc.narg(linked_issue_id)::uuid IS NULL
    OR (
      (ef.linked_issue_id = sqlc.narg(linked_issue_id)::uuid
       OR ef.additional_issue_ids @> ARRAY[sqlc.narg(linked_issue_id)::uuid])
      AND (
        sqlc.narg(visible_workspace_id)::uuid IS NULL
        OR EXISTS (
          SELECT 1 FROM issue i
          WHERE i.id = sqlc.narg(linked_issue_id)::uuid
            AND i.workspace_id = ef.workspace_id
            AND (
              i.project_id IS NULL
              OR EXISTS (
                SELECT 1 FROM project p
                WHERE p.id = i.project_id
                  AND p.workspace_id = i.workspace_id
                  AND p.visibility = 'workspace'
              )
            )
        )
      )
    )
  )
  AND (
    sqlc.narg(created_from)::timestamptz IS NULL
    OR ef.created_at >= sqlc.narg(created_from)::timestamptz
  )
  AND (
    sqlc.narg(created_to)::timestamptz IS NULL
    OR ef.created_at < sqlc.narg(created_to)::timestamptz
  )
  AND (
    sqlc.narg(search_query)::text IS NULL
    OR (sqlc.arg(search_in)::text IN ('title', 'all') AND ef.title ILIKE sqlc.narg(search_query))
    OR (sqlc.arg(search_in)::text IN ('body', 'all') AND ef.body ILIKE sqlc.narg(search_query))
  )
ORDER BY
  CASE ef.status
    WHEN 'pending' THEN 1
    WHEN 'accepted' THEN 2
    WHEN 'in_progress' THEN 3
    WHEN 'awaiting_verification' THEN 4
    WHEN 'closed' THEN 5
    WHEN 'declined' THEN 6
    ELSE 99
  END,
  ef.updated_at DESC
LIMIT sqlc.arg(page_limit) OFFSET sqlc.arg(page_offset);

-- name: CountExperienceFeedback :one
SELECT count(*)::bigint
FROM experience_feedback ef
WHERE ef.workspace_id = sqlc.arg(workspace_id)
  AND (sqlc.narg(type_key)::text IS NULL OR COALESCE(ef.type_override, ef.type_key) = sqlc.narg(type_key))
  AND (sqlc.narg(scene_key)::text IS NULL OR ef.scene_key = sqlc.narg(scene_key))
  AND (sqlc.narg(source_workspace_id)::uuid IS NULL OR ef.source_workspace_id = sqlc.narg(source_workspace_id))
  AND (
    sqlc.narg(visible_workspace_id)::uuid IS NULL
    OR ef.source_workspace_id = sqlc.narg(visible_workspace_id)
    OR ef.reporter_user_id = sqlc.narg(visible_user_id)
  )
  AND (
    cardinality(sqlc.narg(type_keys)::text[]) = 0
    OR COALESCE(ef.type_override, ef.type_key) = ANY (sqlc.narg(type_keys)::text[])
  )
  AND (
    cardinality(sqlc.narg(submitter_ids)::uuid[]) = 0
    OR ef.reporter_user_id = ANY (sqlc.narg(submitter_ids)::uuid[])
  )
  AND (
    (cardinality(sqlc.narg(assignee_ids)::uuid[]) = 0 AND NOT sqlc.arg(include_unassigned)::bool)
    -- A non-hub viewer must not infer hidden issue assignees from filter results.
    OR CASE WHEN sqlc.narg(visible_workspace_id)::uuid IS NOT NULL AND ef.linked_issue_id IS NOT NULL
         THEN sqlc.arg(include_unassigned)::bool
         ELSE ef.handler_id = ANY (sqlc.narg(assignee_ids)::uuid[])
              OR (sqlc.arg(include_unassigned)::bool AND ef.handler_id IS NULL)
       END
  )
  AND (
    cardinality(sqlc.narg(status_in)::text[]) = 0
    OR ef.status = ANY (sqlc.narg(status_in)::text[])
  )
  -- Linked-task status is its own filter (the 关联任务号 column header); it
  -- never narrows the worksheet-status or other attribute filters.
  AND (
    cardinality(sqlc.narg(linked_issue_statuses)::text[]) = 0
    OR id IN (
      SELECT f.id
      FROM experience_feedback f
      JOIN issue i ON i.workspace_id = f.workspace_id
        AND (i.id = f.linked_issue_id OR i.id = ANY (f.additional_issue_ids))
      WHERE f.workspace_id = sqlc.arg(workspace_id)
        AND i.status = ANY (sqlc.narg(linked_issue_statuses)::text[])
        AND (
          sqlc.narg(visible_workspace_id)::uuid IS NULL
          OR i.project_id IS NULL
          OR EXISTS (
            SELECT 1 FROM project p
            WHERE p.id = i.project_id
              AND p.workspace_id = i.workspace_id
              AND p.visibility = 'workspace'
          )
        )
    )
  )
  -- One linked task, primary or additional: the issue page's feedback row.
  -- Like the linked-status filter, a non-hub viewer cannot probe an issue
  -- in a private project through it.
  AND (
    sqlc.narg(linked_issue_id)::uuid IS NULL
    OR (
      (ef.linked_issue_id = sqlc.narg(linked_issue_id)::uuid
       OR ef.additional_issue_ids @> ARRAY[sqlc.narg(linked_issue_id)::uuid])
      AND (
        sqlc.narg(visible_workspace_id)::uuid IS NULL
        OR EXISTS (
          SELECT 1 FROM issue i
          WHERE i.id = sqlc.narg(linked_issue_id)::uuid
            AND i.workspace_id = ef.workspace_id
            AND (
              i.project_id IS NULL
              OR EXISTS (
                SELECT 1 FROM project p
                WHERE p.id = i.project_id
                  AND p.workspace_id = i.workspace_id
                  AND p.visibility = 'workspace'
              )
            )
        )
      )
    )
  )
  AND (
    sqlc.narg(created_from)::timestamptz IS NULL
    OR ef.created_at >= sqlc.narg(created_from)::timestamptz
  )
  AND (
    sqlc.narg(created_to)::timestamptz IS NULL
    OR ef.created_at < sqlc.narg(created_to)::timestamptz
  )
  AND (
    sqlc.narg(search_query)::text IS NULL
    OR (sqlc.arg(search_in)::text IN ('title', 'all') AND ef.title ILIKE sqlc.narg(search_query))
    OR (sqlc.arg(search_in)::text IN ('body', 'all') AND ef.body ILIKE sqlc.narg(search_query))
  );

-- name: ListExperienceFeedbackSources :many
SELECT f.source_workspace_id AS workspace_id, w.name, w.slug, count(*)::bigint AS count
FROM experience_feedback f
JOIN workspace w ON w.id = f.source_workspace_id
WHERE f.workspace_id = $1
GROUP BY f.source_workspace_id, w.name, w.slug
ORDER BY count(*) DESC, w.name ASC;

-- name: CountExperienceFeedbackByStatus :one
SELECT count(*)::bigint
FROM experience_feedback
WHERE workspace_id = $1 AND status = $2;

-- name: CountExperienceFeedbackNeedsVerifyForReporter :one
SELECT count(*)::bigint
FROM experience_feedback
WHERE workspace_id = $1
  AND status = 'awaiting_verification'
  AND reporter_user_id = $2;

-- name: CreateExperienceFeedbackEvent :one
INSERT INTO experience_feedback_event (
    workspace_id, feedback_id, kind, actor_type, actor_id, from_status, to_status, payload
) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8
)
RETURNING *;

-- name: ListExperienceFeedbackEvents :many
SELECT *
FROM experience_feedback_event
WHERE workspace_id = $1 AND feedback_id = $2
ORDER BY created_at ASC;

-- name: CreateExperienceFeedbackComment :one
INSERT INTO experience_feedback_comment (
    workspace_id, feedback_id, parent_id, author_type, author_id, content
) VALUES (
    $1, $2, $3, $4, $5, $6
)
RETURNING *;

-- name: ListExperienceFeedbackComments :many
SELECT *
FROM experience_feedback_comment
WHERE workspace_id = $1 AND feedback_id = $2
ORDER BY created_at ASC;

-- name: DeleteExperienceFeedbackByWorkspace :exec
DELETE FROM experience_feedback_comment
WHERE workspace_id = $1;

-- name: DeleteExperienceFeedbackEventsByWorkspace :exec
DELETE FROM experience_feedback_event
WHERE workspace_id = $1;

-- name: DeleteExperienceFeedbackCountersByWorkspace :exec
DELETE FROM experience_feedback_counter
WHERE workspace_id = $1;

-- name: DeleteExperienceFeedbackRowsByWorkspace :exec
DELETE FROM experience_feedback
WHERE workspace_id = $1;
-- name: UpdateExperienceFeedbackContent :one
UPDATE experience_feedback
SET title = $3,
    body = $4,
    scene_key = $5,
    type_override = NULLIF(COALESCE(sqlc.narg(new_type_key)::text, type_override), type_key),
    updated_at = now()
WHERE workspace_id = $1 AND id = $2
RETURNING *;

-- name: DeleteExperienceFeedback :exec
DELETE FROM experience_feedback
WHERE workspace_id = $1 AND id = $2;

-- name: CountExperienceFeedbackCommentsByFeedbackIDs :many
SELECT feedback_id, COUNT(*)::int AS comment_count
FROM experience_feedback_comment
WHERE workspace_id = sqlc.arg(workspace_id)
  AND feedback_id = ANY(sqlc.arg(feedback_ids)::uuid[])
GROUP BY feedback_id;

-- name: DeleteExperienceFeedbackCommentsByFeedback :exec
DELETE FROM experience_feedback_comment
WHERE workspace_id = $1 AND feedback_id = $2;

-- name: DeleteExperienceFeedbackEventsByFeedback :exec
DELETE FROM experience_feedback_event
WHERE workspace_id = $1 AND feedback_id = $2;


-- name: CreateExperienceFeedbackIdempotency :one
INSERT INTO experience_feedback_idempotency (
    workspace_id, idempotency_key, request_hash
) VALUES (
    $1, $2, $3
)
ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
RETURNING *;

-- name: GetExperienceFeedbackIdempotency :one
SELECT *
FROM experience_feedback_idempotency
WHERE workspace_id = $1 AND idempotency_key = $2;

-- name: SetExperienceFeedbackIdempotencyFeedback :exec
UPDATE experience_feedback_idempotency
SET feedback_id = $3
WHERE workspace_id = $1 AND idempotency_key = $2;

-- name: DeleteExperienceFeedbackIdempotencyByFeedback :exec
DELETE FROM experience_feedback_idempotency
WHERE feedback_id = $1;

-- name: ListFeedbackTitles :many
-- Candidates for the similar-title hint, ranked in Go. Bounded to the most
-- recently updated feedback so a request costs the same however large the
-- hub grows.
SELECT type_key, number, title, scene_key, status, COALESCE(type_override, type_key)::text AS current_type_key
FROM experience_feedback
WHERE workspace_id = sqlc.arg(workspace_id)
  AND (
    sqlc.narg(visible_workspace_id)::uuid IS NULL
    OR source_workspace_id = sqlc.narg(visible_workspace_id)
    OR reporter_user_id = sqlc.narg(visible_user_id)
  )
ORDER BY updated_at DESC, id
LIMIT 1000;

-- name: ListFeedbackLinkedIssues :many
SELECT id, number, status, project_id, assignee_type, assignee_id
FROM issue
WHERE workspace_id = $1 AND id = ANY(sqlc.arg(ids)::uuid[]);

-- name: LockFeedbackLinks :one
SELECT * FROM experience_feedback
WHERE workspace_id = $1 AND id = $2
FOR NO KEY UPDATE;

-- name: SetFeedbackLinks :one
UPDATE experience_feedback
SET linked_issue_id = $3, additional_issue_ids = $4, updated_at = now()
WHERE workspace_id = $1 AND id = $2
RETURNING *;

-- name: ListFeedbackActorNames :many
SELECT 'member'::text AS actor_type, id, name FROM "user"
WHERE id = ANY(sqlc.arg(user_ids)::uuid[])
UNION ALL
SELECT 'agent'::text AS actor_type, id, name FROM agent
WHERE workspace_id = sqlc.arg(workspace_id) AND id = ANY(sqlc.arg(agent_ids)::uuid[]);

-- name: ListExperienceFeedbackReporters :many
-- Everyone who reported feedback the viewer can see, for the submitter
-- filter: hub feedback is reported from source workspaces whose people are
-- usually not hub members. A non-hub viewer passes visible_* like the list.
SELECT u.id, u.name
FROM "user" u
WHERE u.id IN (
  SELECT f.reporter_user_id
  FROM experience_feedback f
  WHERE f.workspace_id = sqlc.arg(workspace_id)
    AND (
      sqlc.narg(visible_workspace_id)::uuid IS NULL
      OR f.source_workspace_id = sqlc.narg(visible_workspace_id)
      OR f.reporter_user_id = sqlc.narg(visible_user_id)
    )
)
ORDER BY u.name, u.id
LIMIT 500;

-- name: ListFeedbackActorNamesByIDs :many
-- Names of the members, agents and squads in a feedback's timeline, comments
-- and linked tasks. The rows were already authorized through the feedback,
-- and agents of source workspaces act on it too, so agents are not scoped to
-- one workspace.
SELECT 'member'::text AS actor_type, id, name FROM "user"
WHERE id = ANY(sqlc.arg(user_ids)::uuid[])
UNION ALL
SELECT 'agent'::text AS actor_type, id, name FROM agent
WHERE id = ANY(sqlc.arg(agent_ids)::uuid[])
UNION ALL
SELECT 'squad'::text AS actor_type, id, name FROM squad
WHERE id = ANY(sqlc.arg(squad_ids)::uuid[]);

-- name: ListFeedbackSourcesLinkedToIssue :many
-- Source workspaces of the feedback linked to an issue, primary or additional.
-- An empty result means an issue change cannot have touched any feedback.
SELECT DISTINCT source_workspace_id
FROM experience_feedback
WHERE workspace_id = sqlc.arg(workspace_id)
  AND (linked_issue_id = sqlc.arg(issue_id)::uuid
       OR additional_issue_ids @> ARRAY[sqlc.arg(issue_id)::uuid]);

-- name: ListFeedbackSourceWorkspaceIDs :many
-- Every workspace that submitted feedback stored in this one; empty when the
-- workspace stores no feedback.
SELECT DISTINCT source_workspace_id
FROM experience_feedback
WHERE workspace_id = $1;

-- name: ListFeedbackStatusTimes :many
-- When each feedback last entered each status. The caller picks the status of
-- the row it already read, so a concurrent transition cannot mix the two.
SELECT feedback_id, to_status::text AS status, max(created_at)::timestamptz AS entered_at
FROM experience_feedback_event
WHERE workspace_id = sqlc.arg(workspace_id)
  AND feedback_id = ANY(sqlc.arg(feedback_ids)::uuid[])
  AND to_status IS NOT NULL
  AND from_status IS DISTINCT FROM to_status
GROUP BY feedback_id, to_status;

-- name: RecordFeedbackAttachmentRemoved :one
-- Adds the history entry for a file removed from a feedback and returns the
-- workspaces to notify. The caller holds the attachment row while feedback
-- deletion takes the feedback row first, so this must not lock the feedback.
WITH feedback AS (
    SELECT id, workspace_id, source_workspace_id
    FROM experience_feedback
    WHERE experience_feedback.id = sqlc.arg(feedback_id)
), recorded AS (
    INSERT INTO experience_feedback_event (workspace_id, feedback_id, kind, actor_type, actor_id, payload)
    SELECT workspace_id, id, 'system', sqlc.arg(actor_type), sqlc.arg(actor_id), sqlc.arg(payload)
    FROM feedback
)
SELECT workspace_id, source_workspace_id FROM feedback;
