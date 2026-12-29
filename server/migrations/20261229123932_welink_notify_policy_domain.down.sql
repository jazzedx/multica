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

-- Put the pre-VTX-521 studio's shape back: groups back into
-- welink_recipient_group and group_ids, frequency back to its TEXT enum,
-- condition back to NULL (it was nullable there).
CREATE TABLE IF NOT EXISTS welink_recipient_group (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    name TEXT NOT NULL,
    member_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS group_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
    IF to_regclass('welink_notify_group') IS NOT NULL THEN
        INSERT INTO welink_recipient_group (id, workspace_id, name, member_ids, created_at, updated_at)
        SELECT group_id, workspace_id, name, member_ids, created_at, updated_at
        FROM welink_notify_group
        ON CONFLICT (id) DO NOTHING;
    END IF;
END $$;
UPDATE welink_notify_policy p
SET group_ids = COALESCE((
    SELECT jsonb_agg(g.group_id::text ORDER BY g.group_id)
    FROM jsonb_array_elements_text(p.recipient_group_ids) AS refs(value)
    JOIN welink_notify_group g
      ON g.workspace_id = p.workspace_id AND g.group_id::text = refs.value
), '[]'::jsonb)
WHERE jsonb_array_length(p.group_ids) = 0
  AND jsonb_array_length(p.recipient_group_ids) > 0;

DO $$
DECLARE
    frequency_type text;
BEGIN
    SELECT data_type INTO frequency_type
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'welink_notify_policy'
      AND column_name = 'frequency';
    IF frequency_type = 'jsonb' THEN
        ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_frequency_check;
        ALTER TABLE welink_notify_policy RENAME COLUMN frequency TO frequency_json;
        ALTER TABLE welink_notify_policy ADD COLUMN frequency TEXT NOT NULL DEFAULT 'once';
        UPDATE welink_notify_policy
        SET frequency = CASE COALESCE(frequency_json, '{}'::jsonb)->>'dedupe_window'
                WHEN '15m' THEN 'dedupe_15m'
                WHEN '30m' THEN 'dedupe_30m'
                WHEN '2h' THEN 'dedupe_2h'
                WHEN '24h' THEN 'dedupe_24h'
                ELSE 'once'
            END;
        ALTER TABLE welink_notify_policy DROP COLUMN frequency_json;
    END IF;
END $$;
ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_frequency_check;
ALTER TABLE welink_notify_policy
    ADD CONSTRAINT welink_notify_policy_frequency_check
    CHECK (frequency IN ('once', 'dedupe_15m', 'dedupe_30m', 'dedupe_2h', 'dedupe_24h'));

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

ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS sort_order;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS enabled;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS recipient_group_ids;
ALTER TABLE welink_notify_policy DROP COLUMN IF EXISTS condition;

DROP TABLE IF EXISTS welink_notify_group;
