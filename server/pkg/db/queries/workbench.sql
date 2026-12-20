-- name: ListWorkbench :many
-- Search and visibility are applied before the counters. A page beyond the
-- last match still returns its updated totals, even after concurrent edits.
WITH facts AS MATERIALIZED (
    SELECT i.id, i.number, i.project_id, i.parent_issue_id, i.status, i.due_date,
           i.assignee_id, i.assignee_type,
           COALESCE(i.last_activity_at, i.updated_at) AS activity_at,
           COALESCE(CASE WHEN i.assignee_type = 'member' THEN i.assignee_id
                   ELSE COALESCE(i.requester_user_id,
                       CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
                   END = sqlc.arg('viewer_id')::uuid, false) AS responsible,
           EXISTS (
               SELECT 1 FROM inbox_item m
               WHERE m.workspace_id = i.workspace_id AND m.issue_id = i.id
                 AND m.recipient_type = 'member' AND m.recipient_id = sqlc.arg('viewer_id')::uuid
                 AND m.type = 'mentioned' AND NOT m.read AND NOT m.archived
                 AND (m.snoozed_until IS NULL OR m.snoozed_until <= now())
           ) AS mentioned,
           (i.status = 'blocked' OR EXISTS (
               SELECT 1 FROM effective_issue_blocker b
               JOIN issue dep ON dep.id = b.blocker_issue_id AND dep.workspace_id = b.workspace_id
               WHERE b.workspace_id = i.workspace_id AND b.issue_id = i.id
                 AND NOT (dep.status = ANY(sqlc.arg('terminal_keys')::text[]))
           ) OR EXISTS (
               SELECT 1 FROM issue_dependency d
               JOIN issue dep ON dep.id = d.depends_on_issue_id AND dep.workspace_id = i.workspace_id
               WHERE d.issue_id = i.id AND d.type = 'blocked_by'
                 AND NOT (dep.status = ANY(sqlc.arg('terminal_keys')::text[]))
           )) AS blocked,
           CASE WHEN i.status IN ('in_review', 'blocked') THEN (
               SELECT a.created_at FROM activity_log a
               WHERE a.issue_id = i.id AND a.action = 'status_changed'
               ORDER BY a.created_at DESC, a.id DESC LIMIT 1
           ) END AS status_since,
           run.status AS run_state, run.created_at AS queued_at, run.completed_at,
           run.started_at, run.fire_at,
           EXISTS (
               SELECT 1 FROM issue_wakeup w
               WHERE w.workspace_id = i.workspace_id AND w.issue_id = i.id
                 AND w.system_rule = 'child_done' AND w.enabled AND w.disabled_at IS NULL
                 AND EXISTS (
                     SELECT 1 FROM issue c
                     WHERE c.workspace_id = i.workspace_id AND c.parent_issue_id = i.id
                       AND NOT (c.status = ANY(sqlc.arg('terminal_keys')::text[]))
                       AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(c.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
                 )
           ) AS children_pending
    FROM issue i
    LEFT JOIN LATERAL (
        SELECT q.status, q.created_at, q.completed_at, q.started_at, q.fire_at
        FROM agent_task_queue q
        WHERE q.issue_id = i.id AND NOT (q.agent_id = ANY(sqlc.arg('hidden_agent_ids')::uuid[]))
        ORDER BY q.created_at DESC, q.id DESC LIMIT 1
    ) run ON true
    WHERE i.workspace_id = sqlc.arg('workspace_id')::uuid
      AND NOT (i.status = ANY(sqlc.arg('terminal_keys')::text[]))
      AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(i.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
      AND (sqlc.narg('project_id')::uuid IS NULL OR i.project_id = sqlc.narg('project_id')::uuid)
      AND (sqlc.arg('owner')::text = 'all' OR i.assignee_type = sqlc.arg('owner')::text
           OR (sqlc.arg('owner')::text = 'agent' AND i.assignee_type = 'squad'))
      AND (sqlc.arg('search')::text = '' OR strpos(lower(i.title), lower(sqlc.arg('search')::text)) > 0
           OR strpos(lower(sqlc.arg('prefix')::text || '-' || i.number::text), lower(sqlc.arg('search')::text)) > 0)
), signals AS (
    SELECT f.*,
           (f.mentioned OR (f.responsible AND (f.assignee_type = 'member' OR f.status = 'in_review'
              OR f.blocked OR f.run_state = 'failed'))) IS TRUE AS mine,
           f.status = 'in_review' AND f.responsible AS review,
           CASE WHEN f.status = 'in_review' THEN 'review'
                WHEN f.blocked THEN 'blocked'
                WHEN f.run_state = 'failed' THEN 'failed'
                WHEN f.run_state = 'waiting_local_directory' THEN 'directory'
                WHEN f.run_state IN ('dispatched','running') THEN 'running'
                WHEN f.run_state IN ('queued','deferred') AND f.fire_at > now() THEN 'scheduled'
                WHEN f.run_state IN ('queued','deferred') THEN 'queue'
                WHEN f.children_pending THEN 'children'
                ELSE 'none' END AS reason,
           GREATEST(f.activity_at, f.queued_at, f.started_at, f.completed_at) AS last_active
    FROM facts f
), timed AS (
    SELECT s.*,
           CASE WHEN s.reason IN ('review','blocked') THEN COALESCE(s.status_since, s.activity_at)
                WHEN s.reason = 'failed' THEN COALESCE(s.completed_at, s.last_active)
                WHEN s.reason IN ('directory','queue') THEN COALESCE(s.started_at, s.queued_at)
                WHEN s.reason = 'children' THEN s.last_active END AS waiting_since,
           s.reason = 'none' AND s.status = ANY(sqlc.arg('started_keys')::text[])
               AND s.last_active <= now() - interval '48 hours' AS stale
    FROM signals s
), alerts AS (
    SELECT t.*,
           -- A single open issue can need attention for more than one reason.
           COALESCE(t.due_date < sqlc.arg('today')::date, false) AS overdue,
           COALESCE(t.due_date BETWEEN sqlc.arg('today')::date AND sqlc.arg('today')::date + 1, false) AS due_soon,
           (t.blocked OR t.run_state = 'failed') IS TRUE AS trouble
    FROM timed t
), ranked AS MATERIALIZED (
    SELECT t.*,
           CASE WHEN sqlc.arg('scope')::text = 'risk' THEN
               CASE WHEN t.overdue THEN 0 WHEN t.trouble THEN 1 ELSE 2 END
               ELSE 0 END AS urgency,
           CASE sqlc.arg('scope')::text
               WHEN 'risk' THEN t.overdue OR t.due_soon OR t.trouble
               WHEN 'mine' THEN t.mine
               WHEN 'review' THEN t.review
               WHEN 'waiting' THEN t.waiting_since < now() - interval '24 hours'
               WHEN 'stale' THEN t.stale
               WHEN 'unassigned' THEN t.assignee_id IS NULL
               ELSE true END AS matches
    FROM alerts t
), totals AS (
    SELECT count(*) AS open_count,
           count(*) FILTER (WHERE r.mine) AS mine_count,
           count(*) FILTER (WHERE r.review) AS review_count,
           count(*) FILTER (WHERE r.stale) AS stale_count,
           count(*) FILTER (WHERE r.waiting_since < now() - interval '24 hours') AS waiting_count,
           count(*) FILTER (WHERE r.assignee_id IS NULL) AS unassigned_count,
           count(*) FILTER (WHERE r.overdue OR r.due_soon OR r.trouble) AS risk_count,
           count(*) FILTER (WHERE r.overdue) AS overdue_count,
           count(*) FILTER (WHERE r.due_soon) AS due_soon_count,
           count(*) FILTER (WHERE r.trouble) AS trouble_count,
           min(r.waiting_since) FILTER (WHERE r.matches)::timestamptz AS oldest_wait,
           count(*) FILTER (WHERE r.matches) AS total
    FROM ranked r
), page AS (
    SELECT r.* FROM ranked r WHERE r.matches
    ORDER BY r.urgency, r.waiting_since, r.mentioned DESC, r.due_date, r.last_active, r.number
    LIMIT sqlc.arg('page_size')::int OFFSET sqlc.arg('page_offset')::int
)
SELECT totals.*, now()::timestamptz AS generated_at, i.id, i.number, i.title, i.status,
       i.assignee_type, i.assignee_id, i.project_id, i.due_date,
       parent.number AS parent_number, parent.title AS parent_title,
       COALESCE(p.reason, 'none')::text AS reason, COALESCE(p.mentioned, false)::bool AS mentioned,
       COALESCE(p.review, false)::bool AS review,
       COALESCE(p.overdue, false)::bool AS overdue, COALESCE(p.due_soon, false)::bool AS due_soon,
       COALESCE(p.trouble, false)::bool AS trouble,
       COALESCE(p.stale, false)::bool AS stale, p.waiting_since::timestamptz AS waiting_since,
       p.last_active::timestamptz AS last_active
FROM totals
LEFT JOIN page p ON true
LEFT JOIN issue i ON i.id = p.id
LEFT JOIN issue parent ON parent.id = p.parent_issue_id AND parent.workspace_id = i.workspace_id
  AND (sqlc.narg('hidden_project_ids')::uuid[] IS NULL OR NOT (COALESCE(parent.project_id, '00000000-0000-0000-0000-000000000000'::uuid) = ANY(sqlc.narg('hidden_project_ids')::uuid[])))
ORDER BY p.urgency, p.waiting_since, p.mentioned DESC, p.due_date, p.last_active, p.number;
