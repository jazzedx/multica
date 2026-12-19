-- Backups are explicit grants for a single binding. Existing resources stay pinned.
ALTER TABLE vcs_connection ADD COLUMN IF NOT EXISTS relay_fallback_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE workspace_mcp_server ADD COLUMN IF NOT EXISTS relay_fallback_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE workspace_server ADD COLUMN IF NOT EXISTS relay_fallback_ids uuid[] NOT NULL DEFAULT '{}';
