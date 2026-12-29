-- Reverts 20261229022248_cli_login_password_session.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

ALTER TABLE IF EXISTS cli_login_code DROP COLUMN IF EXISTS password_session_version;
