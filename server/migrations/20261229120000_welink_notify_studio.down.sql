DROP TABLE IF EXISTS welink_event_rule;
DROP INDEX IF EXISTS idx_welink_recipient_group_workspace;
DROP TABLE IF EXISTS welink_recipient_group;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'welink_notify_policy_workspace_id_event_key'
    ) THEN
        ALTER TABLE welink_notify_policy ADD CONSTRAINT welink_notify_policy_workspace_id_event_key UNIQUE (workspace_id, event);
    END IF;
END $$;

ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_frequency_check;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS condition;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS group_ids;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS enabled;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS frequency;
