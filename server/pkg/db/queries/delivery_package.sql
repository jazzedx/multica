-- name: ListDeliveryPackagesByWorkspace :many
-- 一个工作区的全部交付扩展，调用方按 project_id 在内存里与可见项目左连接。
SELECT * FROM delivery_package
WHERE workspace_id = sqlc.arg('workspace_id')::uuid
ORDER BY position, project_id;

-- name: UpsertDeliveryPackage :one
-- 没有扩展记录的项目第一次保存就建行：界面不必先建后改发两次请求，
-- 也不会留下只有一行的半成品状态。
INSERT INTO delivery_package (workspace_id, project_id, category_id, delivery_artifact, delivery_target)
VALUES (
    sqlc.arg('workspace_id')::uuid,
    sqlc.arg('project_id')::uuid,
    sqlc.arg('category_id')::text,
    sqlc.arg('delivery_artifact')::text,
    sqlc.arg('delivery_target')::text
)
ON CONFLICT (workspace_id, project_id) DO UPDATE SET
    category_id = EXCLUDED.category_id,
    delivery_artifact = EXCLUDED.delivery_artifact,
    delivery_target = EXCLUDED.delivery_target,
    updated_at = now()
RETURNING *;

-- name: DeleteDeliveryPackagesByProject :exec
DELETE FROM delivery_package WHERE project_id = sqlc.arg('project_id')::uuid;

-- name: ListProjectDeliveryHealth :many
-- One actionable task per visible project. Explicit human assignments take
-- precedence over requesters. Only the latest run on an open issue can fail,
-- and runs of agents hidden from the viewer are ignored, as on the workbench.
WITH signals AS MATERIALIZED (
    SELECT i.id, i.project_id, i.due_date, i.updated_at, i.number,
           i.status = 'in_review' AS reviewing,
           i.status = 'in_review' AND COALESCE(CASE
               WHEN i.assignee_type = 'member' THEN i.assignee_id
               ELSE COALESCE(i.requester_user_id,
                             CASE WHEN i.creator_type = 'member' THEN i.creator_id END)
           END = sqlc.arg('viewer_id')::uuid, false) AS mine,
           -- An issue is blocked when its own status says so, or when it is
           -- already started and an open blocker/dependency holds it up.
           -- Unstarted tasks (todo/backlog) are only waiting to be picked up,
           -- never counted as blocked even if a blocker edge exists.
           (i.status = 'blocked' OR (
               i.status = ANY(sqlc.arg('started_status_keys')::text[])
               AND (EXISTS (
                   SELECT 1 FROM effective_issue_blocker b
                   JOIN issue dep ON dep.id = b.blocker_issue_id AND dep.workspace_id = b.workspace_id
                   WHERE b.workspace_id = i.workspace_id AND b.issue_id = i.id
                     AND NOT (dep.status = ANY(sqlc.arg('terminal_status_keys')::text[]))
               ) OR EXISTS (
                   SELECT 1 FROM issue_dependency d
                   JOIN issue dep ON dep.id = d.depends_on_issue_id AND dep.workspace_id = i.workspace_id
                   WHERE d.issue_id = i.id AND d.type = 'blocked_by'
                     AND NOT (dep.status = ANY(sqlc.arg('terminal_status_keys')::text[]))
               ))
           )) AS blocked,
           COALESCE(latest.status = 'failed', false) AS failed
    FROM issue i
    LEFT JOIN LATERAL (
        SELECT q.status FROM agent_task_queue q
        WHERE q.issue_id = i.id AND NOT (q.agent_id = ANY(sqlc.arg('hidden_agent_ids')::uuid[]))
        ORDER BY q.created_at DESC, q.id DESC LIMIT 1
    ) latest ON true
    WHERE i.workspace_id = sqlc.arg('workspace_id')::uuid
      AND i.project_id = ANY(sqlc.arg('project_ids')::uuid[])
      AND NOT (i.status = ANY(sqlc.arg('terminal_status_keys')::text[]))
), ranked AS (
    SELECT DISTINCT ON (s.project_id) s.project_id, s.id,
           count(*) FILTER (WHERE s.blocked) OVER w AS blocked_count,
           count(*) FILTER (WHERE s.failed) OVER w AS failed_count,
           count(*) FILTER (WHERE s.mine) OVER w AS mine_count,
           CASE WHEN s.mine THEN 'mine' WHEN s.blocked THEN 'blocked'
                WHEN s.failed THEN 'failed' WHEN s.reviewing THEN 'review'
                ELSE 'follow' END AS kind
    FROM signals s
    WINDOW w AS (PARTITION BY s.project_id)
    ORDER BY s.project_id, s.mine DESC NULLS LAST, s.blocked DESC,
             s.failed DESC NULLS LAST, s.reviewing DESC, s.due_date, s.updated_at, s.number
)
SELECT i.project_id, r.blocked_count::bigint AS blocked_issue_count,
       r.failed_count::bigint AS failed_issue_count,
       r.mine_count::bigint AS awaiting_me, r.kind::text AS kind,
       i.id, i.title, i.assignee_type, i.assignee_id
FROM ranked r JOIN issue i ON i.id = r.id;
