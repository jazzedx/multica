-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink notification feedback (VTX-524):
-- 1. Ops alerts only expose 严重 (critical) and 警告 (warning) triggers; the
--    old 信息 (info) level folds into warning.
UPDATE welink_notify_policy
SET condition = jsonb_set(condition, '{level,val}', '"warning"'::jsonb),
    updated_at = now()
WHERE event = 'ops_alert'
  AND condition->'level'->>'val' = 'info';

UPDATE welink_notify_policy
SET min_level = 'warning', updated_at = now()
WHERE event = 'ops_alert' AND min_level = 'info';

-- 2. Templates no longer carry an enable switch: the policy rows' enabled
--    state decides whether an event sends.
ALTER TABLE welink_notify_template DROP COLUMN IF EXISTS enabled;
