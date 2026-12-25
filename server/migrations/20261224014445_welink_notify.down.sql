-- Reverts 20261224014445_welink_notify.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

DROP TABLE IF EXISTS welink_notify_policy;
DROP TABLE IF EXISTS welink_user_binding;
DROP TABLE IF EXISTS welink_installation;
DROP TABLE IF EXISTS global_admin;
