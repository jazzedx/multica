-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink notification policy domain (VTX-521).
--
-- The policy becomes a multi-row, declarative rule: several policies may
-- target the same event, each with its own condition, frequency (dedupe
-- window), recipient groups, enabled flag and ordering. Recipients move from
-- a flat recipient_ids list into named per-workspace groups, where a member
-- belongs to at most one group (enforced by the application layer).

-- 1. Recipient groups. A member belongs to one group; the application moves a
-- member to a new group instead of rejecting the change.
CREATE TABLE IF NOT EXISTS welink_notify_group (
    workspace_id UUID NOT NULL,
    group_id UUID NOT NULL DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    member_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, group_id)
);

-- 2. Policy columns. condition / frequency are JSON objects:
--    condition: {"level":{"op":">=","val":"warning"}} (empty = no filter)
--    frequency: {"dedupe_window":"2h"} or {"dedupe_window":"once"}
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS condition JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS frequency JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS recipient_group_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE welink_notify_policy ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;

-- 3. Multi-row policies: one workspace may hold several policies for the same
-- event (first match by sort_order wins).
ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_workspace_id_event_key;

-- 4. The event catalog is code-maintained: adding an event must not require a
-- CHECK change. Drop the fixed event CHECKs on the policy and the queue.
ALTER TABLE welink_notify_policy DROP CONSTRAINT IF EXISTS welink_notify_policy_event_check;
ALTER TABLE welink_push_queue DROP CONSTRAINT IF EXISTS welink_push_queue_event_check;

-- 5. Backfill legacy min_level into condition (ops_alert level >= min_level).
UPDATE welink_notify_policy
SET condition = jsonb_build_object('level', jsonb_build_object('op', '>=', 'val', min_level))
WHERE min_level IS NOT NULL AND condition = '{}'::jsonb;

-- 6. Backfill the default frequency per event (same windows the old sender
-- used: 2h dedupe for alerts, once per issue for blocked tasks).
UPDATE welink_notify_policy
SET frequency = CASE
        WHEN event = 'ops_alert' THEN '{"dedupe_window":"2h"}'::jsonb
        ELSE '{"dedupe_window":"once"}'::jsonb
    END
WHERE frequency = '{}'::jsonb;

-- 7. Backfill legacy recipient_ids into single-member groups: one group per
-- distinct (workspace, recipient), named after the user.
INSERT INTO welink_notify_group (workspace_id, group_id, name, member_ids)
SELECT DISTINCT ON (p.workspace_id, r.value)
    p.workspace_id,
    gen_random_uuid(),
    COALESCE(NULLIF(btrim(u.name), ''), NULLIF(btrim(u.email), ''), r.value),
    jsonb_build_array(r.value)
FROM welink_notify_policy p
CROSS JOIN LATERAL jsonb_array_elements_text(p.recipient_ids) AS r(value)
LEFT JOIN "user" u ON u.id::text = r.value
WHERE r.value <> ''
  AND NOT EXISTS (
      SELECT 1 FROM welink_notify_group g
      WHERE g.workspace_id = p.workspace_id
        AND g.member_ids = jsonb_build_array(r.value)
  )
ORDER BY p.workspace_id, r.value;

-- 8. Point every legacy policy at the groups of its old recipients.
UPDATE welink_notify_policy p
SET recipient_group_ids = COALESCE((
    SELECT jsonb_agg(g.group_id::text ORDER BY g.created_at, g.group_id)
    FROM jsonb_array_elements_text(p.recipient_ids) AS r(value)
    JOIN welink_notify_group g
      ON g.workspace_id = p.workspace_id
     AND g.member_ids = jsonb_build_array(r.value)
), '[]'::jsonb)
WHERE jsonb_array_length(p.recipient_group_ids) = 0
  AND jsonb_array_length(p.recipient_ids) > 0;
