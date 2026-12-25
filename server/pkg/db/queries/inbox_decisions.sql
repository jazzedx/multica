-- name: ListInboxDecisions :many
-- Read and archive are properties of the notification, not the decision.
-- A question belongs to the member who received its explicit action item, and is
-- pending only while its issue is open. Reopening the issue brings it back.
WITH pending AS (
    SELECT 'question'::text AS kind, c.id AS action_id, c.issue_id, NULL::uuid AS session_id,
           c.author_id AS question_agent, c.created_at,
           COALESCE(c.question #>> '{questions,0,title}', '')::text AS summary
    -- Start from the viewer's own items: comment has no index on question, but
    -- it has one on issue_id. Two items for one question are one decision.
    FROM (SELECT DISTINCT n.issue_id, n.details->>'comment_id' AS comment_id
          FROM inbox_item n
          WHERE n.workspace_id = sqlc.arg(workspace_id) AND n.type = 'agent_question'
            AND n.recipient_type = 'member' AND n.recipient_id = sqlc.arg(viewer_id)) asked
    JOIN comment c ON c.issue_id = asked.issue_id AND c.id::text = asked.comment_id
    JOIN agent a ON a.workspace_id = c.workspace_id AND a.id = c.author_id
    WHERE c.workspace_id = sqlc.arg(workspace_id) AND c.author_type = 'agent'
      AND a.archived_at IS NULL AND a.runtime_id IS NOT NULL
      AND c.deleted_at IS NULL AND c.question IS NOT NULL AND c.question_answered_at IS NULL
    UNION ALL
    SELECT 'review', i.id, i.id, NULL, NULL, i.updated_at, ''
    FROM issue i
    WHERE i.workspace_id = sqlc.arg(workspace_id) AND i.status = 'in_review' AND i.triage_state IS NULL
      AND COALESCE(CASE WHEN i.assignee_type = 'member' THEN i.assignee_id END, i.requester_user_id,
                   CASE WHEN i.creator_type = 'member' THEN i.creator_id END) = sqlc.arg(viewer_id)
    UNION ALL
    SELECT 'action', ar.id, ar.issue_id, ar.chat_session_id, NULL, ar.created_at, ar.summary
    FROM app_action_request ar
    WHERE sqlc.arg(apps_enabled)::boolean AND ar.workspace_id = sqlc.arg(workspace_id)
      AND ar.kind = 'action' AND ar.approver_user_id = sqlc.arg(viewer_id)
      AND ar.status = 'pending' AND ar.expires_at > now()
      AND (ar.issue_id IS NOT NULL OR ar.chat_session_id IS NOT NULL)
      AND (ar.chat_session_id IS NULL OR EXISTS (
        SELECT 1 FROM chat_session s WHERE s.workspace_id = ar.workspace_id
          AND s.id = ar.chat_session_id AND s.creator_id = sqlc.arg(viewer_id)))
)
SELECT pending.kind::text AS kind, pending.action_id::text AS action_id,
       COALESCE(pending.question_agent::text,'')::text AS question_agent,
       COALESCE(pending.session_id::text,'')::text AS session_id,
       COALESCE(i.id::text,'')::text AS issue_id, COALESCE(i.title,'')::text AS title,
       COALESCE(i.number,0)::int AS issue_number, left(pending.summary, 240)::text AS summary
FROM pending
LEFT JOIN issue i ON i.id = pending.issue_id AND i.workspace_id = sqlc.arg(workspace_id)
LEFT JOIN project p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
WHERE (pending.issue_id IS NULL OR i.id IS NOT NULL)
  AND (pending.kind <> 'question' OR NOT (i.status = ANY(sqlc.arg(terminal_status_keys)::text[])))
  AND (i.project_id IS NULL OR (p.id IS NOT NULL AND p.archived_at IS NULL
    AND (sqlc.narg(hidden_project_ids)::uuid[] IS NULL OR NOT (p.id = ANY(sqlc.narg(hidden_project_ids)::uuid[])))))
ORDER BY pending.created_at, pending.action_id;
