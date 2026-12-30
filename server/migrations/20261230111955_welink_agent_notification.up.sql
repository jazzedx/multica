-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink 通知中心 MCP（VTX-564）：智能体经 MCP 向发起人本人发送通知。
-- 队列记录智能体来源与运行归属，供投递日志与按发起人隔离的查询使用。
ALTER TABLE welink_push_queue DROP CONSTRAINT IF EXISTS welink_push_queue_event_check;
ALTER TABLE welink_push_queue
    ADD CONSTRAINT welink_push_queue_event_check
    CHECK (event IN ('ops_alert', 'blocked_task', 'agent_notification'));

ALTER TABLE welink_push_queue ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'policy';
ALTER TABLE welink_push_queue ADD COLUMN IF NOT EXISTS agent_id UUID;
ALTER TABLE welink_push_queue ADD COLUMN IF NOT EXISTS task_id UUID;
ALTER TABLE welink_push_queue ADD COLUMN IF NOT EXISTS initiator_user_id UUID;
ALTER TABLE welink_push_queue ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

-- 智能体通知事件也出现在通知策略页的事件目录中；策略校验允许该事件。
ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_event_check;
ALTER TABLE welink_notify_policy
    ADD CONSTRAINT welink_notify_policy_event_check
    CHECK (event IN ('ops_alert', 'blocked_task', 'agent_notification'));
