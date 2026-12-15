-- 列表的排序索引：首版 position 恒为 0，等价于按 project_id 稳定排序。
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_delivery_package_workspace_position
    ON delivery_package (workspace_id, position, project_id);
