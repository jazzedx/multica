-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- 智能体通知按幂等键与发起人唯一：并发重试只保留一条队列记录。
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_welink_push_queue_agent_idem
    ON welink_push_queue (workspace_id, event_ref, recipient_kind, recipient_id)
    WHERE event = 'agent_notification';
