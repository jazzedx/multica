-- Reverts 20261225072608_welink_push_queue.up.sql.
-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

DROP TABLE IF EXISTS welink_delivery_log;
DROP TABLE IF EXISTS welink_push_queue;
