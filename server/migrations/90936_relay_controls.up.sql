-- Preferences do not change the station to which existing grants are bound.
ALTER TABLE workspace_relay ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false;
ALTER TABLE vcs_connection ADD COLUMN IF NOT EXISTS preferred_relay_id uuid;
ALTER TABLE workspace_mcp_server ADD COLUMN IF NOT EXISTS preferred_relay_id uuid;
ALTER TABLE workspace_server ADD COLUMN IF NOT EXISTS preferred_relay_id uuid;
