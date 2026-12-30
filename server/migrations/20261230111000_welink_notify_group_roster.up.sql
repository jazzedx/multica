-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- WeLink group robot roster (VTX-561): the uploaded group member list and the
-- accounts to @ in group messages. Both are empty for member groups.
ALTER TABLE welink_notify_group ADD COLUMN IF NOT EXISTS roster JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE welink_notify_group ADD COLUMN IF NOT EXISTS at_accounts JSONB NOT NULL DEFAULT '[]'::jsonb;
