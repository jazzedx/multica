-- Which agents may run commands and read files on a server. Servers that
-- exist before this migration keep their previous behaviour (every agent);
-- servers created afterwards start with no agent allowed.
ALTER TABLE workspace_server ADD COLUMN IF NOT EXISTS agent_access text NOT NULL DEFAULT 'all';
ALTER TABLE workspace_server ALTER COLUMN agent_access SET DEFAULT 'selected';
ALTER TABLE workspace_server ADD COLUMN IF NOT EXISTS allowed_agent_ids uuid[] NOT NULL DEFAULT '{}';
