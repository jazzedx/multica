-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- 记录已经改用 WeLink Connected App 的智能体（VTX-577 评审整改）：
-- 即使目录禁用、应用被撤销或降为只读，这些智能体也不能退回旧 {"type":"welink"}
-- 共享 MCP 注入路径；历史条目本身不删除，仍由工作区管理员决定去留。
CREATE TABLE IF NOT EXISTS welink_agent_migration (
    agent_id UUID PRIMARY KEY,
    workspace_id UUID NOT NULL,
    migrated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
