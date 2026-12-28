-- Reverts 20261228073719_connection_mode_cleanup.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE workspace_server DROP COLUMN IF EXISTS connection_mode;
