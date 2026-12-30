-- Reverts 20261230111956_welink_agent_notification_idem_idx.up.sql.
-- Fork migration. Guard the index in case it is already gone.
DROP INDEX CONCURRENTLY IF EXISTS idx_welink_push_queue_agent_idem;
