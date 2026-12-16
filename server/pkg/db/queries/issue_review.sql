-- name: LatestIssueReviewReply :one
-- Preview only a visible comment on this issue. Machine logs, task payloads
-- and output from another issue are never substitutes for a reply.
SELECT c.id, c.author_id, c.revision, c.created_at, c.updated_at,
       left(c.content, 2400)::text AS excerpt, (length(c.content) > 2400)::bool AS truncated
FROM comment c
WHERE c.workspace_id = @workspace_id AND c.issue_id = @issue_id
  AND c.author_type = 'agent' AND c.type = 'comment' AND c.deleted_at IS NULL
  AND NOT (c.author_id = ANY(sqlc.arg('hidden_agent_ids')::uuid[]))
  AND length(btrim(c.content)) > 0
  AND GREATEST(c.created_at, c.updated_at) > COALESCE((
      SELECT a.created_at FROM activity_log a
      WHERE a.workspace_id = c.workspace_id AND a.issue_id = c.issue_id
        AND a.action = 'issue_reviewed' AND a.details->>'decision' = 'return'
      ORDER BY a.created_at DESC, a.id DESC LIMIT 1
  ), '-infinity'::timestamptz)
ORDER BY c.created_at DESC, c.id DESC
LIMIT 1;

-- name: ListIssueReviewHistory :many
SELECT id, actor_id, details, created_at
FROM activity_log
WHERE workspace_id = @workspace_id AND issue_id = @issue_id
  AND action = 'issue_reviewed'
ORDER BY created_at DESC, id DESC
LIMIT 5;

-- name: RecordedReviewSteps :many
-- A configured column may never have been entered. Only return steps
-- present in the timeline, independent of today's column order.
SELECT DISTINCT COALESCE(step.key, '')::text AS status_key
FROM activity_log a
CROSS JOIN LATERAL unnest(ARRAY[a.details->>'from',a.details->>'to']) step(key)
WHERE a.workspace_id = @workspace_id AND a.issue_id = @issue_id
  AND a.action = 'status_changed' AND step.key <> ''
ORDER BY status_key;
