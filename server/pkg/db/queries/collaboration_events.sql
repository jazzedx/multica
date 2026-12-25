-- name: ListCollaborationEvents :many
-- One bounded read of the graph inputs, without attachments, reactions or
-- unrelated comments. The caller reuses the full single-issue timeline for
-- unusually long histories and large individual events.
SELECT i.id AS issue_id,
       e.event_id, e.created_at,
       COALESCE(e.actor_type, '')::text AS actor_type, e.actor_id,
       COALESCE(e.action, '')::text AS action,
       COALESCE(e.details, '{}'::jsonb)::jsonb AS details,
       COALESCE(e.content, '')::text AS content, e.source_task_id,
       COALESCE(e.oversized, false)::boolean AS oversized
FROM issue i
LEFT JOIN LATERAL (
    SELECT event_id, created_at, actor_type, actor_id, action, details, content,
           source_task_id, oversized
    FROM (
        (SELECT a.id AS event_id, a.created_at, a.actor_type, a.actor_id, a.action,
                CASE WHEN octet_length(a.details::text) <= 8192 THEN a.details END AS details,
                NULL::text AS content, NULL::uuid AS source_task_id,
                octet_length(a.details::text) > 8192 AS oversized
         FROM activity_log a
         WHERE a.workspace_id = i.workspace_id AND a.issue_id = i.id
           AND a.action IN ('created', 'assignee_changed', 'status_changed',
                            'wakeup_created', 'wakeup_triggered', 'wakeup_checkin', 'squad_leader_evaluated')
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT sqlc.arg('event_limit')::int)
        UNION ALL
        (SELECT c.id, c.created_at, c.author_type, c.author_id, ''::text,
                NULL::jsonb, CASE WHEN octet_length(c.content) <= 8192 THEN c.content END,
                c.source_task_id, octet_length(c.content) > 8192
         FROM comment c
         WHERE c.workspace_id = i.workspace_id AND c.issue_id = i.id AND c.deleted_at IS NULL
           AND c.type = 'comment' AND strpos(c.content, 'mention://') > 0
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT sqlc.arg('event_limit')::int)
    ) recent
    ORDER BY created_at DESC, event_id DESC
    LIMIT sqlc.arg('event_limit')::int
) e ON true
WHERE i.workspace_id = sqlc.arg('workspace_id')::uuid AND i.id = ANY(sqlc.arg('issue_ids')::uuid[])
  AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL
       OR NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
ORDER BY i.id, e.created_at, e.event_id;
