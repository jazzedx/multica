-- name: LockDueReviewReminders :many
-- Match the workbench review clock and reviewAllowed. Keep the recipient
-- selection inside the visibility boundary, including manager fallback.
WITH review AS (
    SELECT i.id, i.workspace_id, p.visibility, p.id AS project_id,
           COALESCE((
               SELECT a.created_at FROM activity_log a
               WHERE a.issue_id = i.id AND a.action = 'status_changed'
               ORDER BY a.created_at DESC, a.id DESC LIMIT 1
           ), i.last_activity_at, i.updated_at) AS since,
           COALESCE(CASE WHEN i.assignee_type = 'member' THEN i.assignee_id END,
                    i.requester_user_id, CASE WHEN i.creator_type = 'member' THEN i.creator_id END) AS responsible
    FROM issue i
    JOIN workspace w ON w.id = i.workspace_id AND w.deletion_pending_at IS NULL
    LEFT JOIN project p ON p.id = i.project_id AND p.workspace_id = i.workspace_id
    WHERE i.workspace_id = sqlc.arg('workspace_id')::uuid AND i.status = 'in_review' AND i.triage_state IS NULL
      AND (i.project_id IS NULL OR (p.id IS NOT NULL AND p.archived_at IS NULL))
), reviewer AS (
    SELECT DISTINCT ON (r.id) r.id AS issue_id, r.since, m.user_id
    FROM review r JOIN member m ON m.workspace_id = r.workspace_id
    WHERE r.since <= now() - interval '48 hours'
      AND (m.role IN ('owner','admin') OR (m.role = 'member' AND m.user_id = r.responsible))
      AND (r.visibility IS DISTINCT FROM 'private' OR EXISTS (
          SELECT 1 FROM project_member pm WHERE pm.workspace_id = r.workspace_id
            AND pm.project_id = r.project_id AND pm.user_id = m.user_id
      ))
    ORDER BY r.id, (m.user_id = r.responsible) DESC NULLS LAST, (m.role = 'owner') DESC, m.id
)
SELECT i.id, i.title, reviewer.user_id
FROM issue i JOIN reviewer ON reviewer.issue_id = i.id
LEFT JOIN notification_preference pref ON pref.workspace_id = i.workspace_id AND pref.user_id = reviewer.user_id
WHERE i.workspace_id = sqlc.arg('workspace_id')::uuid AND i.status = 'in_review' AND i.triage_state IS NULL
  AND pref.preferences->>'assignments' IS DISTINCT FROM 'muted'
  AND NOT EXISTS (
      SELECT 1 FROM agent_task_queue q WHERE q.issue_id = i.id
        AND q.status IN ('running','waiting_local_directory','queued','dispatched','deferred')
  )
  AND NOT EXISTS (
      SELECT 1 FROM inbox_item n WHERE n.workspace_id = i.workspace_id AND n.issue_id = i.id
        AND n.recipient_type = 'member' AND n.recipient_id = reviewer.user_id
        AND n.type = 'review_requested' AND n.created_at >= reviewer.since
  )
ORDER BY reviewer.since, i.id
LIMIT 100 FOR NO KEY UPDATE OF i SKIP LOCKED;
