-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink notification settings rebuild (VTX-524): several policies per event,
-- per-policy frequency and enabled state, recipient groups, and the per-event
-- condition schema / notification template.

ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS frequency TEXT NOT NULL DEFAULT 'once';
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS group_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS condition JSONB;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'welink_notify_policy_frequency_check'
    ) THEN
        ALTER TABLE welink_notify_policy
            ADD CONSTRAINT welink_notify_policy_frequency_check
            CHECK (frequency IN ('once', 'dedupe_15m', 'dedupe_30m', 'dedupe_2h', 'dedupe_24h'));
    END IF;
END $$;

-- A workspace may now have several policies for the same event (for example
-- two ops_alert policies with different levels and recipient groups).
ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_workspace_id_event_key;

-- Per-workspace recipient groups: a named set of members a policy delivers to.
CREATE TABLE IF NOT EXISTS welink_recipient_group (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    name TEXT NOT NULL,
    member_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_welink_recipient_group_workspace
    ON welink_recipient_group (workspace_id);

-- Per-workspace event rule: the event-level enable switch, the condition
-- schema edited on the Events & rules tab, and the notification template.
CREATE TABLE IF NOT EXISTS welink_event_rule (
    workspace_id UUID NOT NULL,
    event TEXT NOT NULL CHECK (event IN ('ops_alert', 'blocked_task')),
    enabled BOOLEAN NOT NULL DEFAULT true,
    conditions JSONB NOT NULL DEFAULT '[]'::jsonb,
    title_template TEXT NOT NULL DEFAULT '',
    body_template TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, event)
);
