-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- One relay pool per workspace: every relay-backed service connects to this
-- pool instead of naming a single station. The pool is the primary station
-- and an ordered list of backups.
CREATE TABLE IF NOT EXISTS workspace_relay_pool (
    workspace_id     uuid NOT NULL PRIMARY KEY,
    primary_relay_id uuid,
    backup_relay_ids uuid[] NOT NULL DEFAULT '{}',
    updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Connection mode of a relay-capable resource: adaptive, relay or direct.
ALTER TABLE vcs_connection ADD COLUMN IF NOT EXISTS connection_mode text NOT NULL DEFAULT 'direct';
ALTER TABLE site_app_connection ADD COLUMN IF NOT EXISTS connection_mode text NOT NULL DEFAULT 'direct';

UPDATE vcs_connection SET connection_mode = 'relay'
WHERE relay_id IS NOT NULL AND connection_mode = 'direct';
UPDATE site_app_connection SET connection_mode = 'relay'
WHERE relay_id IS NOT NULL AND connection_mode = 'direct';
