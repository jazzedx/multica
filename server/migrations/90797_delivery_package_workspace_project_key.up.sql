-- Upsert 的冲突目标，也是「一个项目一条扩展记录」的唯一约束。
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_delivery_package_workspace_project
    ON delivery_package (workspace_id, project_id);
