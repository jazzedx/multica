ALTER TABLE workspace_server DROP COLUMN IF EXISTS preferred_relay_id;
ALTER TABLE workspace_mcp_server DROP COLUMN IF EXISTS preferred_relay_id;
ALTER TABLE vcs_connection DROP COLUMN IF EXISTS preferred_relay_id;
ALTER TABLE workspace_relay DROP COLUMN IF EXISTS paused;
