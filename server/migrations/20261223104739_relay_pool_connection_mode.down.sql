-- Reverts 20261223104739_relay_pool_connection_mode.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE site_app_connection DROP COLUMN IF EXISTS connection_mode;
ALTER TABLE vcs_connection DROP COLUMN IF EXISTS connection_mode;
DROP TABLE IF EXISTS workspace_relay_pool;
