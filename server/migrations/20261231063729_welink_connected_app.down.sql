-- Reverts 20261231063729_welink_connected_app.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

DROP TABLE IF EXISTS welink_app_call_delivery;
ALTER TABLE welink_delivery_log DROP COLUMN IF EXISTS upstream_mode;
ALTER TABLE welink_push_queue DROP COLUMN IF EXISTS upstream_mode;
