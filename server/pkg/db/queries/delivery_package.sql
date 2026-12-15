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
-- 每个项目「有没有被阻塞的任务」「有没有失败的运行」，只用来点指标的警示灯。
--
-- 阻塞取 issue_dependency(type='blocked_by') 指向的那条依赖还没进终态；
-- 失败只认最近一次运行失败——一次失败后重跑成功，历史不算问题，所以拿
-- 「最近一次非 failed 运行的时间」当水位。两者都只读行、不写。
SELECT i.project_id,
       count(DISTINCT i.id) FILTER (WHERE EXISTS (
           SELECT 1 FROM issue_dependency d
           JOIN issue dep ON dep.id = d.depends_on_issue_id
           WHERE d.issue_id = i.id
             AND d.type = 'blocked_by'
             AND NOT (dep.status = ANY(sqlc.arg('terminal_status_keys')::text[]))
       ))::bigint AS blocked_issue_count,
       count(DISTINCT i.id) FILTER (WHERE EXISTS (
           SELECT 1 FROM agent_task_queue q
           WHERE q.issue_id = i.id
             AND q.status = 'failed'
             AND q.created_at >= COALESCE((
                 SELECT max(q2.created_at) FROM agent_task_queue q2
                 WHERE q2.issue_id = i.id AND q2.status <> 'failed'
             ), '-infinity'::timestamptz)
       ))::bigint AS failed_issue_count
FROM issue i
WHERE i.workspace_id = sqlc.arg('workspace_id')::uuid
  AND i.project_id = ANY(sqlc.arg('project_ids')::uuid[])
GROUP BY i.project_id;
