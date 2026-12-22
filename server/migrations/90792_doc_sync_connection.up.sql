-- A sync source reaches its knowledge base one of two ways: directly from the
-- server, or through a relay station inside the member's network. Direct is the
-- default, so a workspace with no station can still mirror a wiki. A direct
-- source names its own endpoint and needs neither a station nor an MCP server;
-- a relay source keeps the station it was configured with.
--
-- Feishu and DingTalk are hosted platforms: their connections sign in an
-- application (App ID + App Secret) instead of a member's personal account.
ALTER TABLE doc_sync_source
    ALTER COLUMN relay_id DROP NOT NULL,
    ALTER COLUMN mcp_server_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS connection TEXT NOT NULL DEFAULT 'direct',
    ADD COLUMN IF NOT EXISTS base_url TEXT NOT NULL DEFAULT '' CHECK (char_length(base_url) <= 500),
    ADD COLUMN IF NOT EXISTS app_id TEXT NOT NULL DEFAULT '' CHECK (char_length(app_id) <= 200);

ALTER TABLE doc_sync_source DROP CONSTRAINT IF EXISTS doc_sync_source_provider_check;
ALTER TABLE doc_sync_source
    ADD CONSTRAINT doc_sync_source_provider_check
    CHECK (provider IN ('ones', 'confluence', 'feishu', 'dingtalk'));

ALTER TABLE doc_sync_source DROP CONSTRAINT IF EXISTS doc_sync_source_connection_check;
ALTER TABLE doc_sync_source
    ADD CONSTRAINT doc_sync_source_connection_check
    CHECK (connection IN ('direct', 'relay'));

-- Every source created before this migration was reached through a station;
-- keep it that way instead of silently switching it to a direct connection the
-- server has no credential for.
UPDATE doc_sync_source SET connection = 'relay' WHERE relay_id IS NOT NULL;
