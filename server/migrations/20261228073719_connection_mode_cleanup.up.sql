-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- Remove the adaptive connection mode: an adaptive connection always routed
-- through the relay pool as its fallback, so keep it as relay mode.
UPDATE vcs_connection SET connection_mode = 'relay' WHERE connection_mode = 'adaptive';
UPDATE site_app_connection SET connection_mode = 'relay' WHERE connection_mode = 'adaptive';

-- Server connections use connection modes (direct / relay) like other
-- resources instead of choosing a single relay station.
ALTER TABLE workspace_server ADD COLUMN IF NOT EXISTS connection_mode text NOT NULL DEFAULT 'direct';
UPDATE workspace_server SET connection_mode = 'relay' WHERE relay_id IS NOT NULL AND connection_mode = 'direct';
