-- Reverts 20261230111955_welink_agent_notification.up.sql.
-- Fork migration. Guard objects in case the table is already gone.
ALTER TABLE welink_push_queue DROP COLUMN IF EXISTS idempotency_key;
ALTER TABLE welink_push_queue DROP COLUMN IF EXISTS initiator_user_id;
ALTER TABLE welink_push_queue DROP COLUMN IF EXISTS task_id;
ALTER TABLE welink_push_queue DROP COLUMN IF EXISTS agent_id;
ALTER TABLE welink_push_queue DROP COLUMN IF EXISTS source;

DELETE FROM welink_push_queue WHERE event = 'agent_notification';
ALTER TABLE welink_push_queue DROP CONSTRAINT IF EXISTS welink_push_queue_event_check;
ALTER TABLE welink_push_queue
    ADD CONSTRAINT welink_push_queue_event_check
    CHECK (event IN ('ops_alert', 'blocked_task'));

DELETE FROM welink_notify_policy WHERE event = 'agent_notification';
ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_event_check;
ALTER TABLE welink_notify_policy
    ADD CONSTRAINT welink_notify_policy_event_check
    CHECK (event IN ('ops_alert', 'blocked_task'));
