ALTER TABLE vcs_connection
    ADD COLUMN relay_id uuid,
    ADD COLUMN auth_mode text NOT NULL DEFAULT 'fixed',
    ADD CHECK (auth_mode IN ('fixed', 'personal') AND (auth_mode <> 'personal' OR relay_id IS NOT NULL) AND (relay_id IS NULL OR provider = 'gitlab'));
ALTER TABLE workspace_mcp_server
    ADD COLUMN relay_id uuid,
    ADD COLUMN personal_auth boolean NOT NULL DEFAULT false,
    ADD CHECK (NOT personal_auth OR relay_id IS NOT NULL);
