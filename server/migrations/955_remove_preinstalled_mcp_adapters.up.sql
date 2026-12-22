-- Remove the preinstalled relay-adapter MCP server entries (Confluence, Ones,
-- SonarQube and their sibling adapters). Those apps now connect through
-- Settings → Apps and bind to agents there, so the MCP server library no
-- longer offers the preinstalled-adapter transport.
--
-- agent_mcp_server has no foreign key to workspace_mcp_server, so the agent
-- bindings to the removed entries are cleared first.
DELETE FROM agent_mcp_server
WHERE server_id IN (
    SELECT id FROM workspace_mcp_server
    WHERE config->>'type' = 'relay-adapter'
      AND config->>'adapter' IN ('ones', 'ones-wiki', 'confluence', 'sonarqube', 'devops', 'rbt', 'nexus')
);
DELETE FROM workspace_mcp_server
WHERE config->>'type' = 'relay-adapter'
  AND config->>'adapter' IN ('ones', 'ones-wiki', 'confluence', 'sonarqube', 'devops', 'rbt', 'nexus');
