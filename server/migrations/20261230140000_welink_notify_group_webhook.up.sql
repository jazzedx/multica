-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink group robot webhook (VTX-561): a recipient group may deliver to a
-- WeLink group assistant webhook instead of workspace members. Empty means a
-- regular member group.
ALTER TABLE welink_notify_group ADD COLUMN IF NOT EXISTS webhook_url TEXT NOT NULL DEFAULT '';
