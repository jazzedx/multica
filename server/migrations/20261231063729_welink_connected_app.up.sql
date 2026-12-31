-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink 原生 Connected App（VTX-577）.
-- 投递侧按实际投递持久化上游模式，旧行留空表示未知，不能按当前配置反推历史。
ALTER TABLE welink_push_queue ADD COLUMN IF NOT EXISTS upstream_mode TEXT;
ALTER TABLE welink_delivery_log ADD COLUMN IF NOT EXISTS upstream_mode TEXT;

-- 通用审计表 app_tool_call 不堆叠 WeLink 专用字段；用定制关联表把一次工具调用
-- 精确关联到它的投递，区分同一运行内的多条消息。无外键，随工作区删除清理。
CREATE TABLE IF NOT EXISTS welink_app_call_delivery (
    app_tool_call_id UUID PRIMARY KEY,
    workspace_id UUID NOT NULL,
    delivery_id UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
