-- Reverts 20261229123932_welink_notify_policy_domain.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- Collapse multi-row policies back to one row per (workspace, event) before
-- restoring the old unique constraint (keep the lowest sort_order row).
DELETE FROM welink_notify_policy a
USING welink_notify_policy b
WHERE a.workspace_id = b.workspace_id
  AND a.event = b.event
  AND (a.sort_order, a.created_at, a.id) > (b.sort_order, b.created_at, b.id);

ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_workspace_id_event_key;
ALTER TABLE welink_notify_policy
    ADD CONSTRAINT welink_notify_policy_workspace_id_event_key UNIQUE (workspace_id, event);

-- Restore the fixed event CHECKs (NOT VALID: existing rows may hold a newly
-- declared event).
ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_event_check;
ALTER TABLE welink_notify_policy
    ADD CONSTRAINT welink_notify_policy_event_check
    CHECK (event IN ('ops_alert', 'blocked_task')) NOT VALID;
ALTER TABLE welink_push_queue DROP CONSTRAINT IF EXISTS welink_push_queue_event_check;
ALTER TABLE welink_push_queue
    ADD CONSTRAINT welink_push_queue_event_check
    CHECK (event IN ('ops_alert', 'blocked_task')) NOT VALID;

ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS sort_order;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS enabled;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS recipient_group_ids;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS frequency;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS condition;

DROP TABLE IF EXISTS welink_notify_group;
